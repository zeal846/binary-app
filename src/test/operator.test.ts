import { api } from "@/convex/_generated/api";
import {
  OPERATOR_DEFAULTS,
  OPERATOR_SECONDARY_EMAIL_DEFAULT,
} from "@/convex/operator";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it, vi } from "vitest";

// These tests exercise the REAL backend logic (code generation, encryption,
// validation, mailbox writes) — not the mail channel itself. Make the email
// helper fail fast so tests stay hermetic; the mailbox rows are still written
// with `delivered: false` exactly as they would be on a channel outage.
vi.mock("axios", () => ({
  default: {
    post: vi.fn().mockRejectedValue(new Error("network unavailable in tests")),
  },
}));

/**
 * REAL terminal-operator tests — run against an actual in-memory Convex
 * backend (real schema, real function modules). No mocks: these exercise the
 * genuine mutations that power the gate page's terminal operator dashboard:
 * seeding the encrypted passphrase, server-side validation, and the dynamic
 * pass-code reveal/change flows.
 */
describe("Terminal operator gate (real backend)", () => {
  it("ensureOperator seeds the operator row with the passphrase AES-encrypted (never plaintext)", async () => {
    const { t } = makeTestBackend();

    const res = await t.mutation(api.operator.ensureOperator);
    expect(res.seeded).toBe(true);

    const doc = await t.run((ctx) => ctx.db.query("terminalOperator").first());
    expect(doc?.email).toBe(OPERATOR_DEFAULTS.email);
    // The stored passphrase is encrypted — `<iv hex>.<cipher hex>`.
    expect(doc?.passphraseEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);
    expect(doc?.passphraseEncrypted).not.toContain(OPERATOR_DEFAULTS.passphrase);
    expect(doc?.passphraseEncrypted).not.toContain(OPERATOR_DEFAULTS.passphrase);
  });

  it("ensureOperator is idempotent — never duplicates the row", async () => {
    const { t } = makeTestBackend();
    expect((await t.mutation(api.operator.ensureOperator)).seeded).toBe(true);
    expect((await t.mutation(api.operator.ensureOperator)).seeded).toBe(false);

    const count = await t.run(
      (ctx) => ctx.db.query("terminalOperator").collect(),
    );
    expect(count).toHaveLength(1);
  });

  it("validateOperator accepts only the exact default email + passphrase", async () => {
    const { t } = makeTestBackend();

    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_DEFAULTS.email,
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(true);

    // Wrong passphrase.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_DEFAULTS.email,
          passphrase: "wrong-passphrase",
        })
      ).ok,
    ).toBe(false);

    // Wrong email.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: "someone.else@gmail.com",
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(false);

    // Case-insensitive email, whitespace-trimmed.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: "  SHCSTECHY@GMAIL.COM ",
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(true);
  });

  it("validateOperator accepts the SECONDARY operator email with the SAME passphrase", async () => {
    const { t } = makeTestBackend();

    // The secondary operator email (akimprinciples@yahoo.com) unlocks the
    // landing page with the exact same passphrase as the primary.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_SECONDARY_EMAIL_DEFAULT,
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(true);

    // Case-insensitive + trimmed, like the primary.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: "  AKIMPRINCIPLES@YAHOO.COM ",
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(true);

    // A wrong passphrase fails on the secondary too.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_SECONDARY_EMAIL_DEFAULT,
          passphrase: "wrong-passphrase",
        })
      ).ok,
    ).toBe(false);

    // After a passphrase change (via the emailed code) the new passphrase
    // validates on BOTH emails; the old one no longer does.
    await t.action(api.operator.requestOperatorPassCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    await t.mutation(api.operator.changeOperatorPassphrase, {
      code: mail!.passCode!,
      newPassphrase: "SecondarySharedPass1!",
    });
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_SECONDARY_EMAIL_DEFAULT,
          passphrase: "SecondarySharedPass1!",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_SECONDARY_EMAIL_DEFAULT,
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(false);
  });

  it("requestOperatorPassCode emails a 6-digit code to the stored operator email", async () => {
    const { t } = makeTestBackend();

    // requestOperatorPassCode sends mail → it runs as a Convex ACTION.
    const res = await t.action(api.operator.requestOperatorPassCode);
    expect(res.sent).toBe(true);

    // The code is delivered to BOTH default operator emails simultaneously
    // (primary + secondary) — every delivery is logged in the mailbox.
    const mails = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(5),
    );
    const passcodeMails = mails.filter((m) => m.kind === "operator-passcode");
    expect(passcodeMails.length).toBeGreaterThanOrEqual(2);
    const tos = new Set(passcodeMails.map((m) => m.to));
    expect(tos.has(OPERATOR_DEFAULTS.email)).toBe(true);
    expect(tos.has(OPERATOR_SECONDARY_EMAIL_DEFAULT)).toBe(true);
    expect(passcodeMails[0]?.passCode).toMatch(/^\d{6}$/);
    expect(passcodeMails[0]?.createdAt).toBeGreaterThan(0);
  });

  it("revealOperatorPassphrase returns the passphrase only with the emailed code", async () => {
    const { t } = makeTestBackend();

    await t.action(api.operator.requestOperatorPassCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );

    const revealed = await t.mutation(api.operator.revealOperatorPassphrase, {
      code: mail!.passCode!,
    });
    expect(revealed.passphrase).toBe(OPERATOR_DEFAULTS.passphrase);

    // A wrong code is rejected outright.
    await expect(
      t.mutation(api.operator.revealOperatorPassphrase, { code: "000000" }),
    ).rejects.toThrow(/invalid or expired/i);
  });

  it("changeOperatorPassphrase swaps the passphrase with the code, then the new one validates", async () => {
    const { t } = makeTestBackend();

    await t.action(api.operator.requestOperatorPassCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );

    const res = await t.mutation(api.operator.changeOperatorPassphrase, {
      code: mail!.passCode!,
      newPassphrase: "NewOperatorPass1!",
    });
    expect(res.ok).toBe(true);

    // The new passphrase validates; the old one no longer does.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_DEFAULTS.email,
          passphrase: "NewOperatorPass1!",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_DEFAULTS.email,
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(false);

    // Still encrypted at rest.
    const doc = await t.run((ctx) => ctx.db.query("terminalOperator").first());
    expect(doc?.passphraseEncrypted).not.toContain("NewOperatorPass1!");
    expect(doc?.passphraseEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);
  });

  it("changeOperatorPassphrase rejects a wrong code and a short passphrase", async () => {
    const { t } = makeTestBackend();

    await expect(
      t.mutation(api.operator.changeOperatorPassphrase, {
        code: "123456",
        newPassphrase: "ValidNewPass1!",
      }),
    ).rejects.toThrow(/invalid or expired/i);

    await t.action(api.operator.requestOperatorPassCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    await expect(
      t.mutation(api.operator.changeOperatorPassphrase, {
        code: mail!.passCode!,
        newPassphrase: "short",
      }),
    ).rejects.toThrow(/at least 8 characters/i);
  });

  it("the operator EMAIL is stored encrypted and never exposed — reveal requires the emailed code", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    // At rest the email is ENCRYPTED — never the plaintext.
    const doc = await t.run((ctx) => ctx.db.query("terminalOperator").first());
    expect(doc?.emailEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);
    expect(doc?.emailEncrypted).not.toContain(OPERATOR_DEFAULTS.email);

    // Wrong passphrase cannot start the reveal.
    await expect(
      t.mutation(api.operator.verifyOperatorEmailCode, {
        code: "123456",
        passphrase: "wrong-passphrase",
      }),
    ).rejects.toThrow(/invalid operator passphrase/i);

    // Request the reveal code → emailed to EVERY default operator email
    // (primary + secondary simultaneously).
    await t.action(api.operator.requestOperatorEmailCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    const revealMails = await t.run((ctx) =>
      ctx.db
        .query("operatorMailbox")
        .order("desc")
        .take(5)
        .then((rows) => rows.filter((r) => r.kind === "operator-email-code")),
    );
    expect(revealMails.length).toBeGreaterThanOrEqual(2);
    expect(
      new Set(revealMails.map((r) => r.to)).has(OPERATOR_DEFAULTS.email),
    ).toBe(true);
    expect(
      new Set(revealMails.map((r) => r.to)).has(
        OPERATOR_SECONDARY_EMAIL_DEFAULT,
      ),
    ).toBe(true);
    expect(mail?.kind).toBe("operator-email-code");
    expect(mail?.passCode).toMatch(/^\d{6}$/);

    // A wrong code is rejected.
    await expect(
      t.mutation(api.operator.verifyOperatorEmailCode, {
        code: "000000",
        passphrase: OPERATOR_DEFAULTS.passphrase,
      }),
    ).rejects.toThrow(/invalid or expired reveal code/i);

    // The correct code (with the passphrase) reveals the email for a short
    // window — visible but unchangeable.
    const revealed = await t.mutation(api.operator.verifyOperatorEmailCode, {
      code: mail!.passCode!,
      passphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(revealed.ok).toBe(true);
    expect(revealed.email).toBe(OPERATOR_DEFAULTS.email);
    expect(revealed.visibleUntil).toBeGreaterThan(Date.now());

    const after = await t.run((ctx) => ctx.db.query("terminalOperator").first());
    expect(after?.emailVisibleUntil).toBe(revealed.visibleUntil);
  });

  it("updateOperatorEmail commits a new hidden email while the reveal window is open, then hides it again", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    await t.action(api.operator.requestOperatorEmailCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    await t.mutation(api.operator.verifyOperatorEmailCode, {
      code: mail!.passCode!,
      passphrase: OPERATOR_DEFAULTS.passphrase,
    });

    // While the window is open the email may be changed + updated.
    const res = await t.mutation(api.operator.updateOperatorEmail, {
      passphrase: OPERATOR_DEFAULTS.passphrase,
      newEmail: "new.operator@binary.ai",
    });
    expect(res.ok).toBe(true);

    // The new email is stored encrypted; the reveal window is closed again.
    const doc = await t.run((ctx) => ctx.db.query("terminalOperator").first());
    expect(doc?.email).toBe("new.operator@binary.ai");
    expect(doc?.emailEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);
    expect(doc?.emailEncrypted).not.toContain("new.operator@binary.ai");
    expect(doc?.emailVisibleUntil).toBeUndefined();

    // Authentication now works with the NEW email (and the same passphrase).
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: "new.operator@binary.ai",
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(true);
    // The old email no longer authenticates.
    expect(
      (
        await t.mutation(api.operator.validateOperator, {
          email: OPERATOR_DEFAULTS.email,
          passphrase: OPERATOR_DEFAULTS.passphrase,
        })
      ).ok,
    ).toBe(false);
  });

  it("updateOperatorEmail refuses once the reveal window has elapsed (email hidden again)", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    await t.action(api.operator.requestOperatorEmailCode);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    await t.mutation(api.operator.verifyOperatorEmailCode, {
      code: mail!.passCode!,
      passphrase: OPERATOR_DEFAULTS.passphrase,
    });

    // Let the reveal window elapse — the email becomes hidden again and can
    // no longer be changed until a fresh code is requested.
    await t.run(async (ctx) => {
      const doc = await ctx.db.query("terminalOperator").first();
      if (doc) await ctx.db.patch(doc._id, { emailVisibleUntil: Date.now() - 1 });
    });
    await expect(
      t.mutation(api.operator.updateOperatorEmail, {
        passphrase: OPERATOR_DEFAULTS.passphrase,
        newEmail: "someone.else@binary.ai",
      }),
    ).rejects.toThrow(/reveal window has elapsed/i);
  });

  it("isOperatorSession is true only for the signed-in terminal operator", async () => {
    const { t, asUser } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    // A regular subscriber signed in with their own email → NOT the operator.
    const subscriber = await asUser();
    await subscriber.harness.mutation(api.auth.register.createAccount, {
      email: "jane@example.com",
      password: "JanePass123!",
    });
    expect(
      await subscriber.harness.query(api.operator.isOperatorSession),
    ).toBe(false);

    // A signed-in session whose email matches the hidden operator email IS the
    // operator (signing up freely on the auth page works for any email).
    // Register the operator email, then bind a harness to THAT account's user
    // id (createAccount inserts its own user row — the tester session above
    // would still resolve to tester@binary.ai).
    await t.mutation(api.auth.register.createAccount, {
      email: OPERATOR_DEFAULTS.email,
      password: "OperatorPass1!",
    });
    const operatorUser = await t.run((ctx) =>
      ctx.db
        .query("users")
        .withIndex("email", (q) => q.eq("email", OPERATOR_DEFAULTS.email))
        .first(),
    );
    const operatorHarness = t.withIdentity({ subject: operatorUser!._id });
    expect(
      await operatorHarness.query(api.operator.isOperatorSession),
    ).toBe(true);

    // A signed-in session whose email matches the SECONDARY operator email is
    // also the operator — same functions as the primary (operator console,
    // desktop downloads, code flows).
    await t.mutation(api.auth.register.createAccount, {
      email: OPERATOR_SECONDARY_EMAIL_DEFAULT,
      password: "SecondaryPass1!",
    });
    const secondaryUser = await t.run((ctx) =>
      ctx.db
        .query("users")
        .withIndex("email", (q) =>
          q.eq("email", OPERATOR_SECONDARY_EMAIL_DEFAULT),
        )
        .first(),
    );
    const secondaryHarness = t.withIdentity({ subject: secondaryUser!._id });
    expect(
      await secondaryHarness.query(api.operator.isOperatorSession),
    ).toBe(true);
  });
});
