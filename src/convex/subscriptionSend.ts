import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { rateLimiter } from "./rateLimiter";
import { decryptSecret, encryptSecret } from "./lib/crypto";
import { operatorMailTargets, verifyOperatorCredentials } from "./operator";
import {
  EMAIL_RULES,
  SUBJECT_OPTIONS,
  PASS_CODE_TTL_MS,
  normalizeEmail,
  generatePassCode,
  hashPassCode,
  isExpired,
  isUsed,
} from "./lib/passcodes";

/**
 * Internal mutation powering ALL THREE subscribe-popup flows. It persists the
 * subscription and records the operator mailbox row — it never sends mail
 * itself (outbound mail runs in ACTIONS, where the network + timers are
 * allowed; mutations cannot). The public action (`submitSubscription`) and
 * the `submitSendPasscode` action email the operator afterwards and patch the
 * `delivered` flag via `_markSubscriptionDelivered`.
 *
 * Flows:
 *
 *  1. "Request a passcode" — a unique random pass code is generated and the
 *     subscriber (email + HASHED/encrypted code ONLY) is stored immediately.
 *     The full details + the code are delivered to the terminal operator's
 *     email. The code is never emailed to the subscriber at this point.
 *  2. "Send a passcode" — payment receipt flow. NO pass code is generated and
 *     NO subscriber row is created yet: only the uploaded payment-confirmation
 *     file is stored (in Convex storage) plus a "subscription-payment" mailbox
 *     row (pending) with the subscriber's email, so the operator can confirm,
 *     reject or delete it in the backend. Once confirmed, `confirmPayment`
 *     generates the unique pass code, stores it, and the backend trigger
 *     emails it directly to the subscriber's email.
 *  3. "Other issues" — a plain message to the operator: no pass code, no
 *     subscriber row, just the mailbox row + an operator notification.
 *
 * Declared as an internalMutation so actions can reach it through
 * `internal.subscriptionSend._submitSubscription` without creating a circular
 * type dependency in the generated api graph.
 */

/** Result shape of the shared `_submitSubscription` internal mutation. */
export type SubmitResult = {
  ok: boolean;
  /** null for the send/other flows — no code exists until confirmation. */
  passCode: string | null;
  permitCode: string | null;
  operatorEmail: string | null;
  mailboxId: Id<"operatorMailbox"> | null;
};

export const _submitSubscription = internalMutation({
  args: {
    fullName: v.string(),
    email: v.string(),
    location: v.string(),
    subject: v.string(),
    message: v.string(),
    attachmentStorageId: v.optional(v.id("_storage")),
    attachmentName: v.optional(v.string()),
    attachmentType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = normalizeEmail(args.email);
    if (!EMAIL_RULES.test(email)) {
      throw new Error("Enter a valid email address.");
    }
    // Real rate limit — at most 5 subscription posts per hour per email.
    const rl = await rateLimiter.limit(ctx, "subscriptionSubmit", {
      key: email,
      throws: true,
    });
    void rl;
    for (const [label, value] of [
      ["Full name", args.fullName],
      ["Location", args.location],
      ["Subject", args.subject],
      ["Message", args.message],
    ] as const) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new Error(`${label} is required.`);
      }
    }
    // The subject must be one of the dropdown options (never free text).
    const subject = args.subject.trim();
    if (!(SUBJECT_OPTIONS as readonly string[]).includes(subject)) {
      throw new Error(
        "Choose a subject: Request a passcode, Send a passcode or Other issues.",
      );
    }
    const sendFlow = subject === "Send a passcode";
    if (sendFlow && !args.attachmentStorageId) {
      throw new Error(
        "Upload a payment-confirmation file (PNG/JPG/PDF) before sending a pass code.",
      );
    }
    // "Send a passcode" is the PAYMENT path for an ALREADY-REGISTERED email —
    // the operator only reviews receipts for real subscribers. Unregistered
    // emails can subscribe via "Request a passcode" or send a plain message
    // via "Other issues" (which accepts any email).
    if (sendFlow) {
      const registered = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", email))
        .first();
      if (registered === null) {
        throw new Error(
          "This email address is not registered. Request a passcode first — or select 'Other issues' for a general message.",
        );
      }
    }
    const fullName = args.fullName.trim();
    const location = args.location.trim();
    const message = args.message.trim();
    const now = Date.now();
    const operator = await ctx.db.query("terminalOperator").first();

    // Request flow — only the subscriber's email + pass code are stored in
    // the backend (one code per email), immediately. Pass-code LIFECYCLE:
    //   - An email that already has a LIVE (unexpired) code cannot generate
    //     another one until that code expires (72h) — the existing code is
    //     only ever delivered through the operator's send/confirm channel.
    //   - Once a code has been USED to unlock the landing page it becomes
    //     ACTIVE: the same email can NEVER generate another code again.
    //   - Only after the current code EXPIRES (and was never used) may a
    //     fresh code be generated for the same email.
    let passCode: string | null = null;
    if (subject === "Request a passcode") {
      const existing = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) => q.eq("email", email))
        .first();
      if (existing !== null) {
        if (isUsed(existing)) {
          throw new Error(
            "This pass code has already been used to unlock the landing page — it has become active and cannot be regenerated.",
          );
        }
        if (!isExpired(existing)) {
          throw new Error(
            "This email is already subscribed with a live pass code. Use it in the Subscriber dashboard below — a new one can only be issued after this code expires.",
          );
        }
        // Expired + never used → the email may generate a fresh unique code.
        passCode = generatePassCode();
        const permitCode = generatePassCode();
        await ctx.db.patch(existing._id, {
          passCodeHash: await hashPassCode(passCode),
          passCodeEncrypted: await encryptSecret(passCode),
          permitCodeHash: await hashPassCode(permitCode),
          permitCodeEncrypted: await encryptSecret(permitCode),
          codeUpdatedAt: now,
          // A fresh code gets a fresh 72-hour validity window.
          expiresAt: now + PASS_CODE_TTL_MS,
          permitCodeExpiresAt: now + PASS_CODE_TTL_MS,
        });
      } else {
        passCode = generatePassCode();
        const permitCode = generatePassCode();
        await ctx.db.insert("subscribers", {
          email,
          passCodeHash: await hashPassCode(passCode),
          passCodeEncrypted: await encryptSecret(passCode),
          permitCodeHash: await hashPassCode(permitCode),
          permitCodeEncrypted: await encryptSecret(permitCode),
          status: "active",
          subscribedAt: now,
          codeUpdatedAt: now,
          // The code must be used within 72 hours of being issued.
          expiresAt: now + PASS_CODE_TTL_MS,
          permitCodeExpiresAt: now + PASS_CODE_TTL_MS,
        });
      }
    }

    // The mailbox row carries the full request to the terminal operator.
    const subjectLine = sendFlow
      ? `Pass code request + payment confirmation — ${fullName} (${email})`
      : subject === "Other issues"
        ? `Other issues — ${fullName} (${email})`
        : `New subscription request — ${fullName} (${email})`;
    const body = [
      `Name: ${fullName}`,
      `Email: ${email}`,
      `Location: ${location}`,
      `Subject: ${subject}`,
      `Message: ${message}`,
      ...(sendFlow
        ? [
            `Payment confirmation: ${args.attachmentName?.trim() || "uploaded file"} (${args.attachmentType?.trim() || "file"})`,
          ]
        : []),
      ...(passCode !== null ? [`Subscriber pass code: ${passCode}`] : []),
    ].join("\n");
    let mailboxId: Id<"operatorMailbox"> | null = null;
    if (operator !== null) {
      mailboxId = await ctx.db.insert("operatorMailbox", {
        to: operator.email,
        kind: sendFlow
          ? "subscription-payment"
          : subject === "Other issues"
            ? "subscription-issue"
            : "subscription",
        subject: subjectLine,
        body,
        ...(passCode !== null ? { passCode } : {}),
        createdAt: now,
        // The public action emails the operator afterwards and patches this.
        delivered: false,
        ...(sendFlow
          ? {
              // The row's `to` is the operator — keep the subscriber's email
              // so the backend confirm trigger can issue + email their code.
              subscriberEmail: email,
              paymentStatus: "pending" as const,
              attachmentStorageId: args.attachmentStorageId,
              attachmentName:
                args.attachmentName?.trim() || "payment-confirmation",
              attachmentType:
                args.attachmentType?.trim() || "application/octet-stream",
            }
          : {}),
      });
    }

    return {
      ok: true,
      passCode,
      operatorEmail: operator?.email ?? null,
      mailboxId,
    };
  },
});

/**
 * Record the real delivery outcome of a mailbox row after the calling ACTION
 * emailed the recipient (operator or subscriber). Internal bookkeeping —
 * never called by the frontend directly.
 */
export const _markSubscriptionDelivered = internalMutation({
  args: { mailboxId: v.id("operatorMailbox"), delivered: v.boolean() },
  handler: async (ctx, { mailboxId, delivered }) => {
    const row = await ctx.db.get(mailboxId);
    if (row !== null) {
      await ctx.db.patch(mailboxId, { delivered });
    }
    return { ok: true };
  },
});

/**
 * Operator-only guard — re-verifies the terminal operator's email +
 * passphrase server-side before any operator-managed read or write. Lives in
 * this internal module so the internal cores that manage subscribers can use
 * it without creating a circular module dependency.
 */
async function requireOperator(
  ctx: { db: Parameters<typeof verifyOperatorCredentials>[0]["db"] },
  email: string,
  passphrase: string,
): Promise<void> {
  const ok = await verifyOperatorCredentials(ctx, email, passphrase);
  if (!ok) {
    throw new Error(
      "Unauthorized — valid terminal operator email + passphrase required.",
    );
  }
}

/**
 * Persistence core for `subscriptions.setSubscriberStatus` — the status is
 * patched and the notice mailbox row is queued; the public ACTION emails the
 * subscriber afterwards and patches the delivered flag.
 */
export const _setSubscriberStatusCore = internalMutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    status: v.union(v.literal("active"), v.literal("blocked")),
    reason: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { operatorEmail, operatorPassphrase, email, status, reason },
  ) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) throw new Error("No subscriber with that email address.");
    const blocked = status === "blocked";
    const note = blocked ? reason?.trim() || "Blocked by terminal operator" : undefined;
    await ctx.db.patch(sub._id, {
      status,
      blockedReason: blocked ? note : undefined,
    });
    const subject = blocked
      ? "Your BINARY AI pass code has been blocked"
      : "Your BINARY AI access has been restored";
    const body = blocked
      ? `Your BINARY AI subscriber pass code has been blocked${note ? ` (${note})` : ""}. Contact the terminal operator to restore access.`
      : "Your BINARY AI subscriber pass code has been restored and is active again. Unlock the terminal with the same email + pass code.";
    const mailboxId = await ctx.db.insert("operatorMailbox", {
      to: sub.email,
      kind: "subscriber-notice",
      subject,
      body,
      createdAt: Date.now(),
      delivered: false,
    });
    return { ok: true, status, to: sub.email, subject, mailboxId };
  },
});

/**
 * Persistence core for `subscriptions.regenerateSubscriberCode` — the new
 * random pass code replaces the old one (hash + encrypted) and two mailbox
 * rows (operator + subscriber) are queued; the public ACTION mails both.
 */
export const _regenerateSubscriberCodeCore = internalMutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, email }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) throw new Error("No subscriber with that email address.");
    // A code that has already been used to unlock the landing page has become
    // ACTIVE — it can never be regenerated again, no matter the expiry state.
    if (isUsed(sub)) {
      throw new Error(
        "This pass code has already been used to unlock the landing page — it has become active and cannot be regenerated.",
      );
    }

    const passCode = generatePassCode();
    const now = Date.now();
    await ctx.db.patch(sub._id, {
      passCodeHash: await hashPassCode(passCode),
      passCodeEncrypted: await encryptSecret(passCode),
      codeUpdatedAt: now,
      // A fresh code gets a fresh 72-hour validity window.
      expiresAt: now + PASS_CODE_TTL_MS,
    });

    // The operator notification goes to EVERY default operator email
    // (primary + secondary) simultaneously.
    const operatorMails: Array<{
      to: string;
      subject: string;
      body: string;
      mailboxId: Id<"operatorMailbox">;
    }> = [];
    const targets = await operatorMailTargets(ctx);
    for (const to of targets) {
      const subject = `Updated BINARY AI pass code — ${sub.email}`;
      const body = [
        `A new pass code was issued for subscriber ${sub.email}.`,
        `New pass code: ${passCode}`,
        `The previous code no longer works.`,
      ].join("\n");
      operatorMails.push({
        to,
        subject,
        body,
        mailboxId: await ctx.db.insert("operatorMailbox", {
          to,
          kind: "subscriber-code",
          subject,
          body,
          passCode,
          createdAt: now,
          delivered: false,
        }),
      });
    }
    const subscriberMail = {
      to: sub.email,
      subject: "Your new BINARY AI pass code",
      body: [
        `A new BINARY AI pass code was issued for ${sub.email}.`,
        `New pass code: ${passCode}`,
        `The previous code no longer works.`,
      ].join("\n"),
      mailboxId: await ctx.db.insert("operatorMailbox", {
        to: sub.email,
        kind: "subscriber-code",
        subject: "Your new BINARY AI pass code",
        body: [
          `A new BINARY AI pass code was issued for ${sub.email}.`,
          `New pass code: ${passCode}`,
          `The previous code no longer works.`,
        ].join("\n"),
        passCode,
        createdAt: now,
        delivered: false,
      }),
    };

    return { ok: true, passCode, operatorMails, subscriberMail };
  },
});

/**
 * Persistence core for `subscriptions.triggerSendPasscodes` — queues a
 * delivery row for EVERY subscribed email, one subscriber at a time (the
 * machine never blasts them in parallel). Blocked subscribers are skipped;
 * expired codes are auto-refreshed with a fresh 72-hour window. The public
 * ACTION mails every queued row afterwards.
 */
export const _queuePasscodeResends = internalMutation({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const rows = await ctx.db.query("subscribers").collect();
    const queued: Array<{
      to: string;
      subject: string;
      passCode: string;
      mailboxId: Id<"operatorMailbox">;
    }> = [];
    let skipped = 0;
    for (const sub of rows) {
      if (sub.status === "blocked") {
        skipped += 1;
        continue;
      }
      // A pass code that was already used to unlock the landing page has
      // become ACTIVE — the operator never sends a replacement for it.
      if (isUsed(sub)) {
        skipped += 1;
        continue;
      }
      // Expired code → issue a fresh one (old one dies, new window starts).
      let code: string;
      if (isExpired(sub)) {
        code = generatePassCode();
        await ctx.db.patch(sub._id, {
          passCodeHash: await hashPassCode(code),
          passCodeEncrypted: await encryptSecret(code),
          codeUpdatedAt: Date.now(),
          expiresAt: Date.now() + PASS_CODE_TTL_MS,
        });
      } else {
        code = await decryptSecret(sub.passCodeEncrypted);
      }
      const subject = "Your BINARY AI subscriber pass code";
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to: sub.email,
        kind: "subscriber-code",
        subject,
        body: [
          `Your BINARY AI subscriber pass code for ${sub.email} is:`,
          code,
          "It is valid for 72 hours from now — use it to unlock the terminal.",
        ].join("\n"),
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      queued.push({ to: sub.email, subject, passCode: code, mailboxId });
    }
    return { ok: true, total: rows.length, queued, skipped };
  },
});

/** Return shape of the `_confirmPaymentCore` internal mutation. */
export type ConfirmCoreResult = {
  ok: boolean;
  alreadyConfirmed: boolean;
  passCode: string;
  to: string | null;
  subject: string | null;
  mailboxId: Id<"operatorMailbox"> | null;
};

/**
 * Persistence core for `subscriptions.confirmPayment` — marks the receipt
 * confirmed, generates + stores the unique pass code (hash + encrypted,
 * 72-hour window) bound to the subscriber's email, and queues the
 * subscriber-code mailbox row. The public ACTION emails the pass code
 * DIRECTLY to the subscriber afterwards.
 */
export const _confirmPaymentCore = internalMutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    mailboxId: v.id("operatorMailbox"),
  },
  handler: async (
    ctx,
    { operatorEmail, operatorPassphrase, mailboxId },
  ): Promise<ConfirmCoreResult> => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const row = await ctx.db.get(mailboxId);
    if (row === null || row.kind !== "subscription-payment") {
      throw new Error("Payment receipt not found.");
    }
    if (row.paymentStatus === "confirmed") {
      return {
        ok: true,
        alreadyConfirmed: true,
        passCode: row.passCode ?? "",
        to: null,
        subject: null,
        mailboxId: null,
      };
    }
    if (row.subscriberEmail == null) {
      throw new Error("Payment receipt has no subscriber email.");
    }
    const email = normalizeEmail(row.subscriberEmail);
    // The send flow only accepts registered emails — confirm replaces their
    // stored unique pass code with a fresh one (old code dies, new 72-hour
    // window starts). Defensive insert for a row removed in the interim.
    const existing = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    // A code already used to unlock the landing page is ACTIVE — the operator
    // can never issue another one for this email, even after payment.
    if (existing !== null && isUsed(existing)) {
      throw new Error(
        "This pass code has already been used to unlock the landing page — it has become active and cannot be regenerated.",
      );
    }
    // Generate the unique pass code (one per email), 72-hour window.
    const passCode = generatePassCode();
    const now = Date.now();
    if (existing !== null) {
      await ctx.db.patch(existing._id, {
        passCodeHash: await hashPassCode(passCode),
        passCodeEncrypted: await encryptSecret(passCode),
        codeUpdatedAt: now,
        expiresAt: now + PASS_CODE_TTL_MS,
      });
    } else {
      await ctx.db.insert("subscribers", {
        email,
        passCodeHash: await hashPassCode(passCode),
        passCodeEncrypted: await encryptSecret(passCode),
        status: "active",
        subscribedAt: now,
        codeUpdatedAt: now,
        expiresAt: now + PASS_CODE_TTL_MS,
      });
    }
    await ctx.db.patch(mailboxId, { paymentStatus: "confirmed" });
    const subject = "Your BINARY AI subscriber pass code";
    const mailboxIdNew = await ctx.db.insert("operatorMailbox", {
      to: email,
      kind: "subscriber-code",
      subject,
      body: [
        `Your BINARY AI subscriber pass code for ${email} is:`,
        passCode,
        "It is valid for 72 hours from now — use it to unlock the terminal.",
      ].join("\n"),
      passCode,
      createdAt: now,
      delivered: false,
    });
    return {
      ok: true,
      alreadyConfirmed: false,
      passCode,
      to: email,
      subject,
      mailboxId: mailboxIdNew,
    };
  },
});

/**
 * Persistence core for `subscriptions.sendSubscriberCode` — the OPERATOR
 * TRIGGER "send": forwards the stored unique pass code DIRECTLY to the
 * subscriber's email, but ONLY while it has not expired (a blocked code is
 * never sent either). Used codes are still deliverable (they are the
 * subscriber's own code), but expired codes are refused outright — the
 * operator must issue a fresh one instead. The public ACTION emails the code
 * and patches the delivered flag.
 */
export const _sendSubscriberCodeCore = internalMutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, email }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) throw new Error("No subscriber with that email address.");
    if (sub.status === "blocked") {
      throw new Error(
        "This subscriber is blocked — restore access before sending the pass code.",
      );
    }
    // The send trigger only forwards a pass code that has NOT expired.
    if (isExpired(sub)) {
      throw new Error(
        "This pass code has expired — issue a fresh one before sending it to the subscriber.",
      );
    }
    const passCode = await decryptSecret(sub.passCodeEncrypted);
    const subject = "Your BINARY AI subscriber pass code";
    const body = [
      `Your BINARY AI subscriber pass code for ${sub.email} is:`,
      passCode,
      "It is valid until it expires (72 hours from issue) — use it to unlock the landing page.",
    ].join("\n");
    const mailboxId = await ctx.db.insert("operatorMailbox", {
      to: sub.email,
      kind: "subscriber-code",
      subject,
      body,
      passCode,
      createdAt: Date.now(),
      delivered: false,
    });
    return { ok: true, to: sub.email, subject, passCode, mailboxId };
  },
});
