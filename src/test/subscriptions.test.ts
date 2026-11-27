import { api, internal } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  OPERATOR_DEFAULTS,
  OPERATOR_SECONDARY_EMAIL_DEFAULT,
} from "@/convex/operator";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it, vi } from "vitest";

// These tests exercise the REAL backend logic (code generation, hashing,
// validation, mailbox writes) — not the mail channel itself. Make the email
// helper fail fast so tests stay hermetic; the mailbox rows are still written
// with `delivered: false` exactly as they would be on a channel outage.
vi.mock("axios", () => ({
  default: {
    post: vi.fn().mockRejectedValue(new Error("network unavailable in tests")),
  },
}));

/**
 * REAL subscriber-subscription tests — run against an actual in-memory Convex
 * backend (real schema, real function modules). No mocks: these exercise the
 * genuine mutations that power the gate page's subscribe popup + subscriber
 * dashboard — unique pass codes per email, hashed storage, delivery to the
 * terminal operator's mailbox, and the email + code validation gate.
 */
describe("Subscriber pass codes (real backend)", () => {
  const SUB = {
    fullName: "Jane Doe",
    email: "jane@example.com",
    location: "Lagos, Nigeria",
    subject: "Request a passcode", // must be one of the popup dropdown options
    message: "Please send me access details for Gold OTC trading.",
  };

  /**
   * The unique code the backend just issued — read from the operator mailbox
   * (the operator's email channel). The public action deliberately does NOT
   * return the plaintext code to the client; only the backend channel holds it.
   */
  async function issuedCode(
    t: ReturnType<typeof makeTestBackend>["t"],
  ): Promise<string> {
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    if (mail?.passCode == null) {
      throw new Error("No pass code found in the operator mailbox.");
    }
    return mail.passCode;
  }

  it("submitSubscription creates a unique pass code bound to the email and notifies the operator", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    const res = await t.action(api.subscriptions.submitSubscription, SUB);
    expect(res.ok).toBe(true);
    // The public action never returns the plaintext code to the client.
    expect(res.passCodeIssued).toBe(true);
    expect(res).not.toHaveProperty("passCode");
    const code = await issuedCode(t);
    expect(code).toMatch(/^\d{6}$/);

    // Stored subscriber row — code is HASHED, never plaintext.
    const sub = await t.run((ctx) =>
      ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first(),
    );
    // Only the EMAIL + pass code are stored (name/location go to the
    // operator mailbox only) — the code is HASHED, never plaintext.
    expect(sub?.email).toBe(SUB.email);
    expect(sub?.passCodeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sub?.passCodeHash).not.toContain(code);

    // The operator mailbox log carries the full request + the code.
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(mail?.kind).toBe("subscription");
    expect(mail?.to).toBe(OPERATOR_DEFAULTS.email);
    expect(mail?.passCode).toBe(code);
    expect(mail?.body).toContain("Jane Doe");
    expect(mail?.body).toContain("jane@example.com");
    expect(mail?.body).toContain("Lagos");
  });

  it("rejects a duplicate subscription for the same email (one code per email)", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    await t.action(api.subscriptions.submitSubscription, SUB);

    await expect(
      t.action(api.subscriptions.submitSubscription, {
        ...SUB,
        fullName: "Jane Doe II",
      }),
    ).rejects.toThrow(/already subscribed/i);

    const count = await t.run((ctx) => ctx.db.query("subscribers").collect());
    expect(count).toHaveLength(1);
  });

  it("issues different pass codes for different emails", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "alice@example.com",
    });
    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "bob@example.com",
    });

    // One unique code per email — the two issued codes differ (read from the
    // operator mailbox channel, newest first).
    const mails = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(2),
    );
    expect(mails[0]?.passCode).toMatch(/^\d{6}$/);
    expect(mails[0]?.passCode).not.toBe(mails[1]?.passCode);
  });

  it("validateSubscriber accepts only the correct email + pass code pair", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code,
        })
      ).ok,
    ).toBe(true);

    // Wrong code for a subscribed email.
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code: "000000",
        })
      ).ok,
    ).toBe(false);

    // Unsubscribed email.
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: "nobody@example.com",
          code,
        })
      ).ok,
    ).toBe(false);
  });

  it("getSubscriber reports subscription status for the auth page hint", async () => {
    const { t } = makeTestBackend();
    await t.action(api.subscriptions.submitSubscription, SUB);

    expect(
      await t.query(api.subscriptions.getSubscriber, {
        email: " JANE@EXAMPLE.COM ",
      }),
    ).toEqual({
      subscribed: true,
      subscribedAt: expect.any(Number),
      status: "active",
      expiresAt: expect.any(Number),
      expired: false,
      usedAt: null,
      used: false,
    });
    expect(
      await t.query(api.subscriptions.getSubscriber, {
        email: "nobody@example.com",
      }),
    ).toEqual({
      subscribed: false,
      subscribedAt: null,
      status: null,
      expiresAt: null,
      expired: false,
      usedAt: null,
      used: false,
    });
  });

  it("stores the pass code encrypted (AES-256-GCM) with an active status", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    const sub = await t.run((ctx) =>
      ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first(),
    );
    // The encrypted copy is recoverable by the backend (for the operator
    // console) — but never contains the plaintext code.
    expect(sub?.passCodeEncrypted).toMatch(/^[0-9a-f]+\.[0-9a-f]+$/);
    expect(sub?.passCodeEncrypted).not.toContain(code);
    expect(sub?.status).toBe("active");
    expect(typeof sub?.codeUpdatedAt).toBe("number");
  });

  it("listSubscribers requires operator credentials and returns stored codes", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Non-operator credentials are rejected server-side.
    await expect(
      t.query(api.subscriptions.listSubscribers, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
      }),
    ).rejects.toThrow(/Unauthorized/i);

    const rows = await t.query(api.subscriptions.listSubscribers, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe(SUB.email);
    expect(rows[0].passCode).toBe(code); // operator recovers the code server-side
    expect(rows[0].status).toBe("active");
    expect(rows[0].used).toBe(false);
    expect(rows[0].usedAt).toBeNull();
  });

  it("setSubscriberStatus blocks then unblocks a pass code (operator-only)", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Block — validation now reports blocked.
    const block = await t.action(api.subscriptions.setSubscriberStatus, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      email: SUB.email,
      status: "blocked",
      reason: "Suspected infringement",
    });
    expect(block.ok).toBe(true);
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code,
      }),
    ).toEqual({ ok: false, blocked: true });

    const rows = await t.query(api.subscriptions.listSubscribers, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(rows[0].status).toBe("blocked");
    expect(rows[0].blockedReason).toBe("Suspected infringement");

    // The subscriber is notified directly (mailbox log + mail attempt).
    const blockedMail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(blockedMail?.kind).toBe("subscriber-notice");
    expect(blockedMail?.to).toBe(SUB.email);
    expect(blockedMail?.body).toContain("blocked");

    // Unblock — the same code works again.
    await t.action(api.subscriptions.setSubscriberStatus, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      email: SUB.email,
      status: "active",
    });
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code,
      }),
    ).toEqual({ ok: true });

    // The restoration notice goes to the subscriber too.
    const restoredMail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(restoredMail?.kind).toBe("subscriber-notice");
    expect(restoredMail?.to).toBe(SUB.email);
    expect(restoredMail?.body).toContain("restored");

    // Non-operator cannot block.
    await expect(
      t.action(api.subscriptions.setSubscriberStatus, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
        email: SUB.email,
        status: "blocked",
      }),
    ).rejects.toThrow(/Unauthorized/i);
  });

  it("regenerateSubscriberCode invalidates the old code and stores the new one", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    const regenerated = await t.action(
      api.subscriptions.regenerateSubscriberCode,
      {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        email: SUB.email,
      },
    );
    expect(regenerated.ok).toBe(true);
    expect(regenerated.passCode).toMatch(/^\d{6}$/);
    expect(regenerated.passCode).not.toBe(code);

    // Old code fails, new code works.
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code: regenerated.passCode,
        })
      ).ok,
    ).toBe(true);

    // The SUBSCRIBER is emailed the new code directly — and the operator is
    // still notified on EVERY default operator email (primary + secondary);
    // all deliveries are logged in the mailbox.
    const mails = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(5),
    );
    const subscriberMail = mails.find((m) => m.to === SUB.email);
    const operatorMails = mails.filter(
      (m) => m.kind === "subscriber-code" && m.to !== SUB.email,
    );
    expect(subscriberMail?.kind).toBe("subscriber-code");
    expect(subscriberMail?.passCode).toBe(regenerated.passCode);
    const tos = new Set(operatorMails.map((m) => m.to));
    expect(tos.has(OPERATOR_DEFAULTS.email)).toBe(true);
    expect(tos.has(OPERATOR_SECONDARY_EMAIL_DEFAULT)).toBe(true);
  });

  it("expires pass codes 72 hours after issue — expired codes cannot unlock", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Valid inside the 72-hour window.
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code,
        })
      ).ok,
    ).toBe(true);

    // The stored row carries a ~72h validity window from issue.
    const sub = await t.run((ctx) =>
      ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first(),
    );
    expect(sub?.expiresAt).toBeGreaterThan(Date.now());
    expect(sub?.expiresAt).toBeGreaterThanOrEqual(
      (sub?.subscribedAt ?? 0) + 72 * 60 * 60 * 1000 - 60_000,
    );

    // Simulate the window elapsing — validation now reports expired.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first();
      if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code,
      }),
    ).toEqual({ ok: false, expired: true });

    // getSubscriber surfaces the expiry to the frontend hint.
    const hint = await t.query(api.subscriptions.getSubscriber, {
      email: SUB.email,
    });
    expect(hint.expired).toBe(true);
    expect(hint.expiresAt).toBeLessThan(Date.now());
  });

  it("regenerating a code resets its 72-hour validity window", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Let the original code expire…
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first();
      if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code,
      }),
    ).toEqual({ ok: false, expired: true });

    // …then a fresh operator-issued code restores access + the window.
    const regenerated = await t.action(
      api.subscriptions.regenerateSubscriberCode,
      {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        email: SUB.email,
      },
    );
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code: regenerated.passCode,
      }),
    ).toEqual({ ok: true });
    const hint = await t.query(api.subscriptions.getSubscriber, {
      email: SUB.email,
    });
    expect(hint.expired).toBe(false);
    expect(hint.expiresAt).toBeGreaterThan(Date.now());
  });

  it("listAuditLog is operator-only and returns the delivery history newest-first", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);

    // Non-operator credentials are rejected server-side.
    await expect(
      t.query(api.subscriptions.listAuditLog, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
      }),
    ).rejects.toThrow(/Unauthorized/i);

    const log = await t.query(api.subscriptions.listAuditLog, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(log.length).toBeGreaterThanOrEqual(1);
    // Newest first — the subscription request is the most recent delivery.
    expect(log[0].kind).toBe("subscription");
    expect(log[0].to).toBe(OPERATOR_DEFAULTS.email);
    expect(log[0].subject).toContain("New subscription request");
    expect(log[0].body).toContain("Jane Doe");
    expect(typeof log[0].createdAt).toBe("number");
    expect(typeof log[0].delivered).toBe("boolean");
  });

  it("listAuditLog joins the ticket + per-broker delay for route reminders", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    // A signed-in trader routed a ticket 40 minutes ago and never confirmed
    // it — the real cron action emails them and logs the reminder.
    const userId = await t.run((ctx) =>
      ctx.db.insert("users", {
        name: "Trader",
        email: "trader@binary.ai",
        role: "user",
      }),
    );
    const routedAt = Date.now() - 40 * 60 * 1000;
    await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        userId: userId as Id<"users">,
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        pair: "Gold OTC",
        direction: "BUY",
        amount: 10,
        payoutPct: 85,
        expirySeconds: 60,
        routedAt,
      }),
    );
    await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});

    const log = await t.query(api.subscriptions.listAuditLog, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    const reminder = log.find((r) => r.kind === "route-reminder");
    expect(reminder).toBeDefined();
    // The ticket context is joined in — broker, ticket, and the per-broker
    // delay that was in effect (actual routing→reminder elapsed minutes).
    expect(reminder?.route?.brokerLabel).toBe("POCKET OPTION");
    expect(reminder?.route?.direction).toBe("BUY");
    expect(reminder?.route?.pair).toBe("Gold OTC");
    expect(reminder?.route?.amount).toBe(10);
    expect(reminder?.route?.delayMinutesUsed).toBe(40);
    expect(reminder?.route?.routedAt).toBe(routedAt);
    // The mail channel fails in tests → the delivery status is surfaced.
    expect(reminder?.delivered).toBe(false);

    // Non-operator still cannot read any of it.
    await expect(
      t.query(api.subscriptions.listAuditLog, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
      }),
    ).rejects.toThrow(/Unauthorized/i);
  });

  it("'Send a passcode' is the PAYMENT path for a REGISTERED email only — stores only the receipt file, no pass code", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    // A real payment-confirmation file in Convex storage.
    const storageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["receipt-bytes"], { type: "image/png" })),
    );

    // Unregistered emails are rejected — only registered subscribers pay.
    await expect(
      t.action(api.sendPasscode.submitSendPasscode, {
        fullName: "Jane Doe",
        email: "jane@example.com",
        location: "Lagos, Nigeria",
        message: "Payment confirmation attached.",
        attachmentStorageId: storageId,
        attachmentName: "receipt.png",
        attachmentType: "image/png",
      }),
    ).rejects.toThrow(/not registered/i);

    // Register the email (request flow), then submit the payment receipt.
    await t.action(api.subscriptions.submitSubscription, SUB);
    const res = await t.action(api.sendPasscode.submitSendPasscode, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      location: "Lagos, Nigeria",
      message: "Payment confirmation attached.",
      attachmentStorageId: storageId,
      attachmentName: "receipt.png",
      attachmentType: "image/png",
    });
    expect(res.ok).toBe(true);
    // No code is issued until the operator confirms the payment in the backend.
    expect(res.passCode).toBeNull();

    // The send flow creates NO new subscriber row — only the existing one.
    const subs = await t.run((ctx) => ctx.db.query("subscribers").collect());
    expect(subs).toHaveLength(1);
    expect(subs[0].email).toBe("jane@example.com");

    // Only the pending payment receipt row exists (file stored in the
    // backend; the subscriber's email attached to the row for the trigger).
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(mail?.kind).toBe("subscription-payment");
    expect(mail?.paymentStatus).toBe("pending");
    expect(mail?.subscriberEmail).toBe("jane@example.com");
    expect(mail?.attachmentStorageId).toBe(storageId);
    expect(mail?.attachmentName).toBe("receipt.png");
    expect(mail?.passCode).toBeUndefined();
  });

  it("confirmPayment is the backend trigger — issues the unique pass code and emails it directly to the subscriber", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    const storageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["receipt-bytes"], { type: "image/png" })),
    );
    // The email must be REGISTERED first — the payment path is for real
    // subscribers only.
    await t.action(api.subscriptions.submitSubscription, SUB);
    const oldCode = await issuedCode(t);
    await t.action(api.sendPasscode.submitSendPasscode, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      location: "Lagos, Nigeria",
      message: "Payment confirmation attached.",
      attachmentStorageId: storageId,
      attachmentName: "receipt.png",
      attachmentType: "image/png",
    });
    const receipt = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(receipt?.paymentStatus).toBe("pending");

    // Operator confirms the receipt — the code is generated, stored, emailed.
    const confirmed = await t.action(api.subscriptions.confirmPayment, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      mailboxId: receipt!._id,
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.passCode).toMatch(/^\d{6}$/);

    // The subscriber row stores the CONFIRMED code (email + HASHED code only,
    // 72h window) — the fresh code replaces the registration-time one.
    const sub = await t.run((ctx) =>
      ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", "jane@example.com"))
        .first(),
    );
    expect(sub?.passCodeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sub?.passCodeHash).not.toContain(confirmed.passCode);
    expect(sub?.status).toBe("active");

    // The CONFIRMED code unlocks the terminal with the SAME email; the old
    // registration code stops working the moment the fresh one is stored.
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: "jane@example.com",
          code: confirmed.passCode,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: "jane@example.com",
          code: oldCode,
        })
      ).ok,
    ).toBe(false);

    // The receipt is marked confirmed; the direct delivery is logged.
    const receiptAfter = await t.run((ctx) => ctx.db.get(receipt!._id));
    expect(receiptAfter?.paymentStatus).toBe("confirmed");
    const subMail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(subMail?.kind).toBe("subscriber-code");
    expect(subMail?.to).toBe("jane@example.com");
    expect(subMail?.passCode).toBe(confirmed.passCode);

    // Non-operator cannot confirm a receipt.
    await expect(
      t.action(api.subscriptions.confirmPayment, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
        mailboxId: receipt!._id,
      }),
    ).rejects.toThrow(/Unauthorized/i);
  });

  it("rejectPayment never issues a code; deletePayment purges the stored receipt file", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    const storageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["receipt-bytes"], { type: "image/png" })),
    );
    // The email must be REGISTERED before it can send a payment receipt.
    await t.action(api.subscriptions.submitSubscription, SUB);
    await t.action(api.sendPasscode.submitSendPasscode, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      location: "Lagos, Nigeria",
      message: "Payment confirmation attached.",
      attachmentStorageId: storageId,
      attachmentName: "receipt.png",
      attachmentType: "image/png",
    });
    const receipt = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );

    // Reject — no fresh pass code is ever issued; the subscriber keeps their
    // original registration code (the send flow never touches it).
    await t.mutation(api.subscriptions.rejectPayment, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      mailboxId: receipt!._id,
    });
    expect(
      (await t.run((ctx) => ctx.db.get(receipt!._id)))?.paymentStatus,
    ).toBe("rejected");
    expect(
      await t.run((ctx) => ctx.db.query("subscribers").collect()),
    ).toHaveLength(1);

    // Delete — the stored file is purged from Convex storage.
    await t.mutation(api.subscriptions.deletePayment, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      mailboxId: receipt!._id,
    });
    const blob = await t.run(async (ctx) => ctx.storage.get(storageId));
    expect(blob).toBeNull();
    const after = await t.run((ctx) => ctx.db.get(receipt!._id));
    expect(after?.paymentStatus).toBe("deleted");
  });

  it("'Other issues' sends a plain message to the operator — no pass code, no subscriber row", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);

    const res = await t.action(api.subscriptions.submitSubscription, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      location: "Lagos, Nigeria",
      subject: "Other issues",
      message: "The terminal is not loading on my phone.",
    });
    expect(res.ok).toBe(true);
    // No code is issued for a plain issue message — and none is returned.
    expect(res.passCodeIssued).toBe(false);
    expect(res).not.toHaveProperty("passCode");

    // No subscriber row is created for a plain issue message.
    expect(
      await t.run((ctx) => ctx.db.query("subscribers").collect()),
    ).toHaveLength(0);

    // The message lands in the operator's mailbox as an issue row.
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(mail?.kind).toBe("subscription-issue");
    expect(mail?.to).toBe(OPERATOR_DEFAULTS.email);
    expect(mail?.body).toContain("The terminal is not loading on my phone.");
    expect(mail?.passCode).toBeUndefined();
  });

  it("triggerSendPasscodes re-sends every stored pass code one subscriber at a time", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "alice@example.com",
    });
    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "bob@example.com",
    });
    const issued = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(2),
    );
    const aCode = issued[1]?.passCode;
    const bCode = issued[0]?.passCode;

    const res = await t.action(api.subscriptions.triggerSendPasscodes, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(res.ok).toBe(true);
    expect(res.total).toBe(2);
    expect(res.skipped).toBe(0);
    expect(res.sent + res.failed).toBe(2);

    // Every subscriber gets a fresh delivery row (same stored code).
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(2),
    );
    expect(mail.map((m) => m.kind)).toEqual(["subscriber-code", "subscriber-code"]);
    expect(new Set(mail.map((m) => m.to))).toEqual(
      new Set(["alice@example.com", "bob@example.com"]),
    );
    // The delivered codes match the codes issued at subscription time.
    const codes = mail.map((m) => m.passCode).sort();
    expect(codes).toEqual([aCode, bCode].sort());

    // Non-operator cannot trigger the bulk send.
    await expect(
      t.action(api.subscriptions.triggerSendPasscodes, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
      }),
    ).rejects.toThrow(/Unauthorized/i);
  });

  it("using a pass code to unlock the landing page makes it ACTIVE — the same email can never generate another one", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Unlock the landing page with the code → it becomes active (usedAt set).
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code,
        })
      ).ok,
    ).toBe(true);
    const sub = await t.run((ctx) =>
      ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first(),
    );
    expect(sub?.usedAt).toBeGreaterThan(0);
    expect(sub?.usedAt).toBeLessThanOrEqual(Date.now());

    // The operator can never regenerate a code for this email again.
    await expect(
      t.action(api.subscriptions.regenerateSubscriberCode, {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        email: SUB.email,
      }),
    ).rejects.toThrow(/has become active and cannot be regenerated/i);

    // The request flow refuses it too (a used code is terminal).
    await expect(
      t.action(api.subscriptions.submitSubscription, {
        ...SUB,
        fullName: "Jane Doe II",
      }),
    ).rejects.toThrow(/has become active and cannot be regenerated/i);

    // The console flags it as used.
    const rows = await t.query(api.subscriptions.listSubscribers, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(rows[0].used).toBe(true);
    expect(rows[0].usedAt).toBe(sub?.usedAt);
  });

  it("a used pass code can never be re-issued even through the payment-confirm path", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // The code unlocks the landing page once → becomes ACTIVE.
    await t.mutation(api.subscriptions.validateSubscriber, {
      email: SUB.email,
      code,
    });

    // The operator uploads a payment receipt for the same (now active) email.
    const storageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["receipt-bytes"], { type: "image/png" })),
    );
    await t.action(api.sendPasscode.submitSendPasscode, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      location: "Lagos, Nigeria",
      message: "Payment confirmation attached.",
      attachmentStorageId: storageId,
      attachmentName: "receipt.png",
      attachmentType: "image/png",
    });
    const receipt = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );

    // Confirming must refuse — the code has become active.
    await expect(
      t.action(api.subscriptions.confirmPayment, {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        mailboxId: receipt!._id,
      }),
    ).rejects.toThrow(/has become active and cannot be regenerated/i);
  });

  it("an expired (never-used) pass code may generate a fresh one via the request flow", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // Force the original code to expire (never used).
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first();
      if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });

    // A live (unexpired) code cannot be replaced — but this one has expired.
    const fresh = await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      fullName: "Jane Doe Renewal",
    });
    expect(fresh.ok).toBe(true);
    expect(fresh.passCodeIssued).toBe(true);

    // The OLD code no longer works — regeneration replaced it on the SAME row
    // with a brand-new 72-hour window, so the old code is simply invalid now
    // (not "expired" — the fresh code's window has just started).
    expect(
      await t.mutation(api.subscriptions.validateSubscriber, {
        email: SUB.email,
        code,
      }),
    ).toEqual({ ok: false });
    const freshCode = await issuedCode(t);
    expect(freshCode).not.toBe(code);
    expect(
      (
        await t.mutation(api.subscriptions.validateSubscriber, {
          email: SUB.email,
          code: freshCode,
        })
      ).ok,
    ).toBe(true);

    // Exactly one subscriber row — the code was replaced, not duplicated.
    expect(
      await t.run((ctx) => ctx.db.query("subscribers").collect()),
    ).toHaveLength(1);
  });

  it("sendSubscriberCode forwards the non-expired unique pass code DIRECTLY to the subscriber's email", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    const code = await issuedCode(t);

    // The operator clicks "send" — the stored code is forwarded as-is.
    const res = await t.action(api.subscriptions.sendSubscriberCode, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
      email: SUB.email,
    });
    expect(res.ok).toBe(true);

    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(mail?.kind).toBe("subscriber-code");
    expect(mail?.to).toBe(SUB.email);
    // The SAME unique code is forwarded — the trigger never invents a new one.
    expect(mail?.passCode).toBe(code);

    // Non-operator cannot trigger the send.
    await expect(
      t.action(api.subscriptions.sendSubscriberCode, {
        operatorEmail: "attacker@example.com",
        operatorPassphrase: "nope",
        email: SUB.email,
      }),
    ).rejects.toThrow(/Unauthorized/i);
  });

  it("sendSubscriberCode refuses EXPIRED and BLOCKED pass codes", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, SUB);
    await issuedCode(t);

    // Expire the code → the send trigger refuses it outright.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first();
      if (row) await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    await expect(
      t.action(api.subscriptions.sendSubscriberCode, {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        email: SUB.email,
      }),
    ).rejects.toThrow(/expired/i);

    // Restore the window, block the subscriber → also refused.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", SUB.email))
        .first();
      if (row)
        await ctx.db.patch(row._id, {
          expiresAt: Date.now() + 72 * 60 * 60 * 1000,
          status: "blocked",
        });
    });
    await expect(
      t.action(api.subscriptions.sendSubscriberCode, {
        operatorEmail: OPERATOR_DEFAULTS.email,
        operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
        email: SUB.email,
      }),
    ).rejects.toThrow(/blocked/i);
  });

  it("triggerSendPasscodes skips subscribers whose code has become ACTIVE (used)", async () => {
    const { t } = makeTestBackend();
    await t.mutation(api.operator.ensureOperator);
    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "alice@example.com",
    });
    await t.action(api.subscriptions.submitSubscription, {
      ...SUB,
      email: "bob@example.com",
    });
    const issued = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").take(2),
    );
    const aCode = issued[1]?.passCode;

    // Alice uses her code to unlock the landing page → it becomes ACTIVE.
    await t.mutation(api.subscriptions.validateSubscriber, {
      email: "alice@example.com",
      code: aCode!,
    });

    const res = await t.action(api.subscriptions.triggerSendPasscodes, {
      operatorEmail: OPERATOR_DEFAULTS.email,
      operatorPassphrase: OPERATOR_DEFAULTS.passphrase,
    });
    expect(res.total).toBe(2);
    // Alice is skipped (active), Bob is delivered.
    expect(res.skipped).toBe(1);
    const mail = await t.run((ctx) =>
      ctx.db.query("operatorMailbox").order("desc").first(),
    );
    expect(mail?.kind).toBe("subscriber-code");
    expect(mail?.to).toBe("bob@example.com");
  });
});
