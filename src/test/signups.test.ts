import { api, internal } from "@/convex/_generated/api";
import { encryptSecret } from "@/convex/lib/crypto";
import {
  PASSWORD_RULES,
  verifyPassword,
} from "@/convex/auth/register";
import { makeTestBackend } from "@/test/convex-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

// operatorRequest logs to the operator mailbox but never touches the wire —
// keep axios quiet anyway so nothing can accidentally resolve over HTTP.
vi.mock("axios", () => ({
  default: { post: vi.fn(async () => ({ status: 200 })) },
}));

const OP_EMAIL = "tester@binary.ai";
const OP_PASSPHRASE = "Gizzard8-Unchanged-Lumber-Refurnish-Copartner";

const APP_URL = "https://app.example.com";
const SITE_URL = "https://proper-sheep-175.convex.site";

/**
 * REAL sign-up email + operator/guest desktop-download tests. The operator's
 * desktop-apps window accepts ANY email (no subscriber gate, no activation
 * password) and registers it for sign-up on the auth page; the console then
 * offers block / unblock / delete / change / update per email. Nothing is
 * mocked — every action mutates the real users / authAccounts / downloads
 * rows and the assertions read them back through the real backend.
 */
describe("Operator sign-up emails + operator/guest downloads (real backend)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function seedOperator() {
    const { t } = makeTestBackend();
    await t.run(async (ctx) => {
      ctx.db.insert("terminalOperator", {
        email: OP_EMAIL,
        passphraseEncrypted: await encryptSecret(OP_PASSPHRASE),
        updatedAt: Date.now(),
      });
    });
    return t;
  }

  /** Register a sign-up account the way the auth page does (with a password). */
  async function seedAccount(
    t: Awaited<ReturnType<typeof seedOperator>>,
    email: string,
  ) {
    await t.mutation(api.auth.register.createAccount, {
      email,
      password: "Passw0rd!",
    });
  }

  it("listSignups requires the terminal operator's credentials and lists every registered email", async () => {
    const t = await seedOperator();
    await seedAccount(t, "alpha@example.com");
    await seedAccount(t, "beta@example.com");

    // Wrong passphrase — refused server-side, nothing listed.
    await expect(
      t.query(api.signups.listSignups, {
        operatorEmail: OP_EMAIL,
        operatorPassphrase: "WRONG-PASSPHRASE",
      }),
    ).rejects.toThrow(/Unauthorized/);
    // Wrong email — refused too.
    await expect(
      t.query(api.signups.listSignups, {
        operatorEmail: "nobody@example.com",
        operatorPassphrase: OP_PASSPHRASE,
      }),
    ).rejects.toThrow(/Unauthorized/);

    const rows = await t.query(api.signups.listSignups, {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
    });
    const emails = rows.map((r) => r.email);
    expect(emails).toContain("alpha@example.com");
    expect(emails).toContain("beta@example.com");
    const alpha = rows.find((r) => r.email === "alpha@example.com")!;
    expect(alpha.status).toBe("active");
    expect(alpha.hasPassword).toBe(true);
  });

  it("operatorRequest accepts ANY email — no subscriber gate — registers it for sign-up, and issues a no-password launcher", async () => {
    const t = await seedOperator();
    // NOT a subscriber — the subscriber-only gate in `request` would refuse
    // this email, but the operator flow must accept it freely.
    const email = "operator.pick@example.com";

    const res = await t.action(api.downloads.operatorRequest, {
      os: "linux",
      email,
      appUrl: APP_URL,
      siteUrl: SITE_URL,
      guest: false,
    });
    expect(res.ok).toBe(true);
    expect(res.filename).toBe("binary-ai.sh");
    expect(res.downloadUrl).toMatch(/^https?:\/\//);
    // The email is registered for sign-up on the auth page (Task 3).
    expect(res.emailRegistered).toBe(true);

    // The users row exists — password-less, awaiting the preferred password
    // from the sign-up form (createAccount ADOPTS it).
    const user = await t.query(internal.auth.register._getUserByEmail, { email });
    expect(user).not.toBeNull();
    expect(user!.email).toBe(email);
    expect(typeof user!.passwordHash).toBe("undefined");
    // The sign-up form can adopt it — no duplicate row, no dead end.
    const adopted = await t.mutation(api.auth.register.createAccount, {
      email,
      password: "Passw0rd!",
    });
    expect(adopted.adopted).toBe(true);
    const after = await t.query(internal.auth.register._getUserByEmail, { email });
    expect(typeof after!.passwordHash).toBe("string");
    expect(await verifyPassword("Passw0rd!", after!.passwordHash!)).toBe(true);

    // The download row records the OPERATOR flow.
    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].flow).toBe("operator");
    expect(rows[0].email).toBe(email);
    expect(rows[0].status).toBe("issued");

    // The launcher is the NO-password edition — it never prompts for an
    // activation password (subscriber launchers do).
    const content = await t.run(async (ctx) => {
      const blob = await ctx.storage.get(rows[0].storageId!);
      return blob === null ? null : await blob.text();
    });
    expect(content).not.toBeNull();
    expect(content!).not.toContain("Activation password");
    expect(content!).toContain("No activation password needed");
  });

  it("operatorRequest guest flow needs no email and binds the launcher to no account", async () => {
    const t = await seedOperator();

    const res = await t.action(api.downloads.operatorRequest, {
      os: "windows",
      email: undefined,
      appUrl: APP_URL,
      siteUrl: SITE_URL,
      guest: true,
    });
    expect(res.ok).toBe(true);
    expect(res.filename).toBe("binary-ai.ps1");
    expect(res.emailRegistered).toBe(false);

    const rows = await t.run((ctx) => ctx.db.query("downloads").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].flow).toBe("guest");
    expect(rows[0].email).toBeUndefined();

    // No users row was created for a guest launcher.
    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(0);

    const content = await t.run(async (ctx) => {
      const blob = await ctx.storage.get(rows[0].storageId!);
      return blob === null ? null : await blob.text();
    });
    expect(content).not.toBeNull();
    expect(content!).toContain("No activation password needed");
  });

  it("block / unblock — a blocked sign-up email can no longer sign in", async () => {
    const t = await seedOperator();
    await seedAccount(t, "blockme@example.com");

    const args = {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
      email: "blockme@example.com",
    };

    await t.mutation(api.signups.setSignupStatus, { ...args, status: "blocked" });
    const blocked = await t.query(internal.auth.register._getUserByEmail, {
      email: "blockme@example.com",
    });
    expect(blocked!.accountBlocked).toBe(true);
    // The auth-page gate treats a blocked email as not registered — the
    // forgot-password OTP flow refuses it and direct sign-in fails.
    expect(
      await t.query(api.auth.register.isRegistered, {
        email: "blockme@example.com",
      }),
    ).toBe(false);
    const list = await t.query(api.signups.listSignups, {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
    });
    expect(list.find((r) => r.email === "blockme@example.com")!.status).toBe("blocked");

    // Unblock restores sign-in.
    await t.mutation(api.signups.setSignupStatus, { ...args, status: "active" });
    const unblocked = await t.query(internal.auth.register._getUserByEmail, {
      email: "blockme@example.com",
    });
    expect(unblocked!.accountBlocked).toBeUndefined();
    expect(
      await t.query(api.auth.register.isRegistered, {
        email: "blockme@example.com",
      }),
    ).toBe(true);
  });

  it("delete permanently removes the account + its auth links — the email is free to sign up fresh", async () => {
    const t = await seedOperator();
    await seedAccount(t, "gone@example.com");
    const before = await t.query(internal.auth.register._getUserByEmail, {
      email: "gone@example.com",
    });
    const userId = before!._id as string;

    await t.mutation(api.signups.deleteSignup, {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
      email: "gone@example.com",
    });

    // User row, linked auth account and sessions are all gone.
    expect(
      await t.query(internal.auth.register._getUserByEmail, {
        email: "gone@example.com",
      }),
    ).toBeNull();
    const accounts = await t.run((ctx) =>
      ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) =>
        q.eq("userId", userId as never),
      ).collect(),
    );
    expect(accounts).toHaveLength(0);
    const users = await t.run((ctx) =>
      ctx.db.query("users").withIndex("email", (q) =>
        q.eq("email", "gone@example.com"),
      ).collect(),
    );
    expect(users).toHaveLength(0);

    // The email is free again — a fresh sign-up succeeds.
    const fresh = await t.mutation(api.auth.register.createAccount, {
      email: "gone@example.com",
      password: "FreshPass1!",
    });
    expect(fresh.ok).toBe(true);
  });

  it("change sets a new preferred password (hashed with the same rules) — the old one no longer matches", async () => {
    const t = await seedOperator();
    await seedAccount(t, "change@example.com");

    const newPassword = "ChangedPass1!";
    expect(PASSWORD_RULES.test(newPassword)).toBe(true);
    await t.mutation(api.signups.changeSignupPassword, {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
      email: "change@example.com",
      newPassword,
    });

    const user = await t.query(internal.auth.register._getUserByEmail, {
      email: "change@example.com",
    });
    expect(typeof user!.passwordHash).toBe("string");
    expect(await verifyPassword(newPassword, user!.passwordHash!)).toBe(true);
    expect(await verifyPassword("Passw0rd!", user!.passwordHash!)).toBe(false);

    // Weak passwords are refused by the same rule set as the sign-up form.
    await expect(
      t.mutation(api.signups.changeSignupPassword, {
        operatorEmail: OP_EMAIL,
        operatorPassphrase: OP_PASSPHRASE,
        email: "change@example.com",
        newPassword: "weak",
      }),
    ).rejects.toThrow(/at least 8 characters/);
  });

  it("update moves the email address — old stops signing in, new resolves to the same account", async () => {
    const t = await seedOperator();
    await seedAccount(t, "old@example.com");

    await t.mutation(api.signups.updateSignupEmail, {
      operatorEmail: OP_EMAIL,
      operatorPassphrase: OP_PASSPHRASE,
      email: "old@example.com",
      newEmail: "new@example.com",
    });

    expect(
      await t.query(internal.auth.register._getUserByEmail, {
        email: "old@example.com",
      }),
    ).toBeNull();
    const moved = await t.query(internal.auth.register._getUserByEmail, {
      email: "new@example.com",
    });
    expect(moved).not.toBeNull();
    // The password hash travels with the account — the SAME password signs in.
    expect(await verifyPassword("Passw0rd!", moved!.passwordHash!)).toBe(true);

    // The linked email-otp auth account points at the new address too, so
    // forgot-password resolves to the same user.
    const accounts = await t.run((ctx) =>
      ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) =>
        q.eq("userId", moved!._id as never),
      ).collect(),
    );
    expect(accounts.some((a) => a.providerAccountId === "new@example.com")).toBe(
      true,
    );

    // Clashing with another registered email is refused.
    await seedAccount(t, "clash@example.com");
    await expect(
      t.mutation(api.signups.updateSignupEmail, {
        operatorEmail: OP_EMAIL,
        operatorPassphrase: OP_PASSPHRASE,
        email: "new@example.com",
        newEmail: "clash@example.com",
      }),
    ).rejects.toThrow(/already registered/);
  });
});
