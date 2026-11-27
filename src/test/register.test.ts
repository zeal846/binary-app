import { api, internal } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL auth-registration tests — run against an actual in-memory Convex
 * backend (real schema, real function modules). No mocks: these exercise the
 * genuine mutations/queries that power the auth page's sign-up, registered-
 * email sign-in gate, and forgot-password flow.
 */
describe("Auth registration (real backend)", () => {
  it("createAccount registers the email + hashed password and links the email-otp account", async () => {
    const { t } = makeTestBackend();

    const result = await t.mutation(api.auth.register.createAccount, {
      email: "Trader@Binary.AI",
      password: "GoldTrades1!",
    });
    expect(result.ok).toBe(true);

    const user = await t.run((ctx) =>
      ctx.db
        .query("users")
        .withIndex("email", (q) => q.eq("email", "trader@binary.ai"))
        .first(),
    );
    expect(user).not.toBeNull();
    // The email is normalized + stored in the backend — the registered-email
    // gate must resolve it.
    expect(user!.email).toBe("trader@binary.ai");
    // Password is never stored in plain text.
    expect(user!.passwordHash).toMatch(/^pbkdf2-sha256\$210000\$/);
    expect(user!.passwordHash).not.toContain("GoldTrades1!");

    // The email-otp auth account is linked so the forgot-password OTP flow
    // resolves to THIS user instead of minting a duplicate.
    const account = await t.run((ctx) =>
      ctx.db
        .query("authAccounts")
        .withIndex("providerAndAccountId", (q) =>
          q
            .eq("provider", "email-otp")
            .eq("providerAccountId", "trader@binary.ai"),
        )
        .unique(),
    );
    expect(account?.userId).toBe(user!._id);
  });

  it("isRegistered flips false → true after createAccount", async () => {
    const { t } = makeTestBackend();

    expect(
      await t.query(api.auth.register.isRegistered, {
        email: "trader@binary.ai",
      }),
    ).toBe(false);

    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });

    expect(
      await t.query(api.auth.register.isRegistered, {
        email: "trader@binary.ai",
      }),
    ).toBe(true);
    // Case/whitespace-insensitive lookup.
    expect(
      await t.query(api.auth.register.isRegistered, {
        email: "  TRADER@BINARY.AI ",
      }),
    ).toBe(true);
  });

  it("createAccount rejects a duplicate registered email", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });

    await expect(
      t.mutation(api.auth.register.createAccount, {
        email: "trader@binary.ai",
        password: "Another1!Pass",
      }),
    ).rejects.toThrow(/already registered/i);
  });

  it("createAccount rejects a weak password and an invalid email", async () => {
    const { t } = makeTestBackend();

    await expect(
      t.mutation(api.auth.register.createAccount, {
        email: "trader@binary.ai",
        password: "short1",
      }),
    ).rejects.toThrow(/at least 8 characters/i);

    await expect(
      t.mutation(api.auth.register.createAccount, {
        email: "not-an-email",
        password: "GoldTrades1!",
      }),
    ).rejects.toThrow(/valid email/i);
  });

  it("_getUserIdByEmail resolves registered emails (direct-email provider gate)", async () => {
    const { t } = makeTestBackend();

    expect(
      await t.query(internal.auth.register._getUserIdByEmail, {
        email: "nobody@binary.ai",
      }),
    ).toBeNull();

    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });
    const userId = await t.query(internal.auth.register._getUserIdByEmail, {
      email: "trader@binary.ai",
    });
    expect(userId).not.toBeNull();
  });

  it("_getUserByEmail returns the full registered doc incl. the password hash", async () => {
    const { t } = makeTestBackend();

    expect(
      await t.query(internal.auth.register._getUserByEmail, {
        email: "nobody@binary.ai",
      }),
    ).toBeNull();

    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });
    const user = await t.query(internal.auth.register._getUserByEmail, {
      email: "trader@binary.ai",
    });
    expect(user?._id).not.toBeNull();
    expect(user?.email).toBe("trader@binary.ai");
    expect(user?.passwordHash).toMatch(/^pbkdf2-sha256\$210000\$/);
  });

  it("verifyPassword matches the stored hash and rejects wrong passwords", async () => {
    const { verifyPassword } = await import("@/convex/auth/register");
    const { t } = makeTestBackend();

    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });
    const user = await t.query(internal.auth.register._getUserByEmail, {
      email: "trader@binary.ai",
    });

    expect(
      await verifyPassword("GoldTrades1!", user!.passwordHash!),
    ).toBe(true);
    expect(await verifyPassword("wrong-password", user!.passwordHash!)).toBe(
      false,
    );
    // Malformed / missing stored hashes never throw — they just fail closed.
    expect(await verifyPassword("GoldTrades1!", "not-a-hash")).toBe(false);
    expect(await verifyPassword("GoldTrades1!", "")).toBe(false);
  });

  it("setPassword updates the registered user's hash (forgot-password path)", async () => {
    const { t } = makeTestBackend();

    await t.mutation(api.auth.register.createAccount, {
      email: "trader@binary.ai",
      password: "GoldTrades1!",
    });
    const userId = await t.query(internal.auth.register._getUserIdByEmail, {
      email: "trader@binary.ai",
    });

    // The forgot-password OTP flow signs the user in, then setPassword runs
    // authenticated as that user — mirroring that here with a bound harness.
    const harness = t.withIdentity({ subject: userId! });
    await harness.mutation(api.auth.register.setPassword, {
      password: "NewGoldPass2!",
    });

    const user = await t.run((ctx) => ctx.db.get(userId!));
    expect(user!.passwordHash).toMatch(/^pbkdf2-sha256\$210000\$/);
    expect(user!.passwordHash).not.toContain("GoldTrades1!");
    expect(user!.passwordHash).not.toContain("NewGoldPass2!");
  });
});
