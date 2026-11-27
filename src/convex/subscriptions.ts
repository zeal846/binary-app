import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  DatabaseReader,
  action,
  mutation,
  query,
} from "./_generated/server";
import { rateLimiter } from "./rateLimiter";
import { trySendCodeEmail, trySendTextEmail } from "./lib/email";
import { decryptSecret, encryptSecret } from "./lib/crypto";
import { sendWhatsAppMessage } from "./lib/whatsapp";
import { getCurrentUser } from "./users";
import { verifyOperatorCredentials } from "./operator";
import {
  expiresAtOf,
  generatePassCode,
  hashPassCode,
  isExpired,
  normalizeEmail,
  PASS_CODE_TTL_MS,
  safeEqualHex,
} from "./lib/passcodes";

/**
 * Subscriber subscriptions — the entry path for new users on the
 * admin/subscribe (gate) page that appears BEFORE the landing page.
 *
 * The subscribe popup's subject line is a dropdown with three flows:
 *
 *  1. "Request a passcode" — the full subscription details (name, email,
 *     location, message) together with a freshly generated pass code are
 *     delivered to the stored terminal operator email. Only the subscriber's
 *     EMAIL + pass code are stored in the backend (one code per email).
 *  2. "Send a passcode" — the subscriber must upload a payment-confirmation
 *     file (PNG/JPG/PDF/…). The file is uploaded to Convex storage and emailed
 *     to the terminal operator as an inline attachment; NO subscriber row or
 *     pass code is created yet. The operator reviews the receipt in the
 *     backend (confirm / reject / delete) — on confirmation the backend
 *     trigger generates the unique pass code, stores it, and emails it
 *     directly to the subscriber's email.
 *  3. "Other issues" — a plain message delivered to the operator; no pass
 *     code is generated and no subscriber row is stored.
 *
 * The pass code is stored TWICE: as a sha-256 hash (fast constant-time
 * validation) and AES-256-GCM encrypted (so the terminal operator can
 * recover it from the backend to block / unblock / change it). The same
 * email is used afterwards for sign-up / sign-in on the auth page.
 *
 * ARCHITECTURE: Convex mutations cannot send outbound mail (no network /
 * timers). So every public function that emails keeps a small persistence
 * core as an internal mutation (`_…Core`) and runs as an ACTION that emails
 * through the shared mail helper and patches the mailbox `delivered` flag
 * via `internal.subscriptionSend._markSubscriptionDelivered`.
 *
 * Every operator-management entry point re-verifies the terminal operator's
 * email + passphrase server-side (`verifyOperatorCredentials`) before reading
 * or mutating subscriber rows — only the operator can block/unblock a pass
 * code, issue a new one, review payment receipts, or trigger a bulk re-send
 * of every stored pass code (one subscriber at a time, expired codes
 * auto-refreshed). Affected subscribers are notified by email, and every
 * delivery is logged in `operatorMailbox`.
 */

export type { SubscriptionSubject } from "./lib/passcodes";
export { SUBJECT_OPTIONS, PASS_CODE_TTL_MS } from "./lib/passcodes";

/**
 * Operator-only guard — re-verifies the terminal operator's email +
 * passphrase server-side before any subscriber-management read or write.
 */
async function requireOperator(
  ctx: { db: DatabaseReader },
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
 * Client upload entry point — returns a one-time upload URL. The subscriber
 * POSTs their payment-confirmation image (PNG/JPG/…) to it and passes the
 * returned storageId to `submitSendPasscode` (subject "Send a passcode").
 */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Client-facing result of the public submit action. The plaintext pass code
 * NEVER leaves the backend — it is only ever delivered to the terminal
 * operator's email and stored HASHED + AES-256-GCM encrypted in the
 * subscriber row (recoverable by the operator in the backend console). The
 * subscriber sees only `passCodeIssued`, so a code cannot be copied out of
 * the browser or the API response; it becomes known only after the operator
 * confirms payment in the backend (emailed directly to the subscriber) or
 * through the operator's own email channel.
 */
type SubmitPublicResult = {
  ok: boolean;
  /** true when a fresh unique pass code was issued ("Request a passcode"). */
  passCodeIssued: boolean;
};

/**
 * Public submit entry (client-facing). Runs as an ACTION — the shared
 * internal mutation persists everything, then the action emails the terminal
 * operator (mutations cannot send mail; actions can). The subscriber's email
 * + pass code are stored for "Request a passcode"; only the payment file is
 * stored for "Send a passcode"; nothing is stored for "Other issues" beyond
 * the operator mailbox row. The pass code is generated + delivered to the
 * operator's email server-side and is NEVER returned to the client — the
 * popup shows it hidden, and it is never emailed to the subscriber at this
 * point (it is only emailed to the subscriber after the operator confirms
 * payment in the backend).
 */
export const submitSubscription = action({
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
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (ctx, args): Promise<SubmitPublicResult> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._submitSubscription,
      args,
    );
    // Deliver to ALL terminal operator default emails (primary + secondary)
    // simultaneously, plus the WhatsApp chat link. The subscriber's own email
    // is the SENDER (from: Full Name <email>) so the operator's inbox reflects
    // the subscriber as the sender — only the app logo appears above the
    // delivered message, never a third-party label. "Other issues" carries
    // the full message as plain text; the other flows carry the pass code
    // through the code channel. The mailbox row's delivered flag records the
    // real outcome.
    if (res.operatorEmail !== null && res.mailboxId !== null) {
      const subject = args.subject.trim();
      const subjectLine =
        subject === "Send a passcode"
          ? `Pass code request + payment confirmation — ${args.fullName.trim()} (${normalizeEmail(args.email)})`
          : subject === "Other issues"
            ? `Other issues — ${args.fullName.trim()} (${normalizeEmail(args.email)})`
            : `New subscription request — ${args.fullName.trim()} (${normalizeEmail(args.email)})`;
      const from = {
        name: args.fullName.trim(),
        email: normalizeEmail(args.email),
      };
      const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
      const emails = targets.emails.length > 0 ? targets.emails : [res.operatorEmail];
      const payload =
        subject === "Other issues"
          ? [
              `Name: ${args.fullName.trim()}`,
              `Email: ${normalizeEmail(args.email)}`,
              `Location: ${args.location.trim()}`,
              `Subject: ${subject}`,
              `Message: ${args.message.trim()}`,
            ].join("\n")
          : [
              `Name: ${args.fullName.trim()}`,
              `Email: ${normalizeEmail(args.email)}`,
              `Location: ${args.location.trim()}`,
              `Subject: ${subject}`,
              `Message: ${args.message.trim()}`,
              ...(res.passCode !== null
                ? [`Subscriber pass code: ${res.passCode}`]
                : []),
            ].join("\n");
      let delivered = true;
      for (const to of emails) {
        try {
          const ok =
            subject === "Other issues"
              ? await trySendTextEmail({ to, subject: subjectLine, text: payload, from })
              : await trySendCodeEmail({
                  to,
                  code: res.passCode ?? "SECURE_NOTICE",
                  appName: subjectLine,
                  from,
                });
          if (!ok) delivered = false;
        } catch {
          delivered = false;
        }
      }
      // WhatsApp chat link — best-effort alongside the inboxes.
      await sendWhatsAppMessage(`📩 ${subjectLine}\n\n${payload}`);
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: res.mailboxId, delivered },
      );
    }
    // The plaintext code stays server-side — the client only learns whether a
    // unique code was issued for this email.
    return { ok: true, passCodeIssued: res.passCode !== null };
  },
});

/**
 * Validate the subscriber email + pass code pair — unlocks the landing page
 * on the subscriber dashboard. Blocked subscribers are rejected with
 * `blocked: true` so the frontend can explain that the operator froze access.
 */
export const validateSubscriber = mutation({
  args: { email: v.string(), code: v.string() },
  handler: async (ctx, { email, code }) => {
    // Real rate limit — 10 pass-code checks per hour per email.
    const rl = await rateLimiter.limit(ctx, "subscriberValidate", {
      key: normalizeEmail(email),
      throws: true,
    });
    void rl;
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) return { ok: false };
    if (sub.status === "blocked") return { ok: false, blocked: true };
    // Codes are only valid for 72 hours after issue — expired codes must be
    // regenerated by the terminal operator before they unlock anything.
    if (isExpired(sub)) return { ok: false, expired: true };
    const hash = await hashPassCode(code.trim());
    if (!safeEqualHex(hash, sub.passCodeHash)) return { ok: false };
    // First successful use marks the code ACTIVE — from this moment the same
    // email can never be used to generate another unique pass code again.
    if (sub.usedAt == null) {
      await ctx.db.patch(sub._id, { usedAt: Date.now() });
    }
    return { ok: true };
  },
});

/**
 * Validate a subscriber's UNIQUE PERMIT CODE — required to access the
 * subscriber's auth page (separate from the pass code). Same 72h validity
 * window; same lifecycle (first use marks it active).
 */
export const validatePermitCode = mutation({
  args: { email: v.string(), permitCode: v.string() },
  handler: async (ctx, { email, permitCode }) => {
    const rl = await rateLimiter.limit(ctx, "subscriberValidate", {
      key: normalizeEmail(email),
      throws: true,
    });
    void rl;
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) return { ok: false };
    if (sub.status === "blocked") return { ok: false, blocked: true };
    if (!sub.permitCodeHash) return { ok: false };
    // 72h validity window
    if (sub.permitCodeExpiresAt && Date.now() > sub.permitCodeExpiresAt) {
      return { ok: false, expired: true };
    }
    const hash = await hashPassCode(permitCode.trim());
    if (!safeEqualHex(hash, sub.permitCodeHash)) return { ok: false };
    // First successful use marks the permit code ACTIVE
    if (sub.permitCodeUsedAt == null) {
      await ctx.db.patch(sub._id, { permitCodeUsedAt: Date.now() });
    }
    return { ok: true };
  },
});

/**
 * SUBSCRIBER SELF-SERVICE — "My access" panel. The signed-in user's own
 * passcode status (active/blocked, used, expiry countdown) plus the real
 * per-OS desktop license status (every download row bound to their email:
 * issued / activated / blocked / expired with its 72h window). Never exposes
 * another subscriber's data — everything is scoped to the signed-in email.
 */
export const myAccess = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (user === null || typeof user.email !== "string") {
      return { signedIn: false, subscriber: null, downloads: [] };
    }
    const email = normalizeEmail(user.email);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    const downloads = await ctx.db
      .query("downloads")
      .withIndex("by_email_issued", (q) => q.eq("email", email))
      .order("desc")
      .take(50);
    return {
      signedIn: true,
      email,
      subscriber:
        sub === null
          ? null
          : {
              email: sub.email,
              status: sub.status ?? "active",
              subscribedAt: sub.subscribedAt,
              expiresAt: expiresAtOf(sub),
              expired: isExpired(sub),
              usedAt: sub.usedAt ?? null,
              used: sub.usedAt != null,
              // Live feed daily trade limit — only applies to live feed;
              // simulated + demo feeds are unlimited.
              liveTradeLimitPerDay: sub.liveTradeLimitPerDay ?? 10,
              liveTradesUsedToday: sub.liveTradesUsedToday ?? 0,
              liveTradesResetDate: sub.liveTradesResetDate ?? null,
              // Broker connection limit — how many brokers a subscriber can connect.
              brokerConnectionLimit: sub.brokerConnectionLimit ?? 1,
              // Subscription plan & duration — controls how long access is granted.
              subscriptionPlan: sub.subscriptionPlan ?? "free",
              subscriptionExpiryAt: sub.subscriptionExpiryAt ?? null,
              subscriptionStartedAt: sub.subscriptionStartedAt ?? null,
            },
      downloads: downloads.map((d) => ({
        id: d._id,
        os: d.os,
        flow: d.flow ?? null,
        status: d.status,
        issuedAt: d.issuedAt,
        activatedAt: d.activatedAt ?? null,
        expiresAt: d.expiresAt ?? null,
        expiredAt: d.expiredAt ?? null,
        blockedAt: d.blockedAt ?? null,
      })),
    };
  },
});

/** Lightweight subscriber lookup — used by the auth page for hints. */
export const getSubscriber = query({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    return sub === null
      ? {
          subscribed: false,
          subscribedAt: null,
          status: null,
          expiresAt: null,
          expired: false,
          usedAt: null,
          used: false,
        }
      : {
          subscribed: true,
          subscribedAt: sub.subscribedAt,
          status: sub.status ?? "active",
          expiresAt: expiresAtOf(sub),
          expired: isExpired(sub),
          usedAt: sub.usedAt ?? null,
          // True once the code unlocked the landing page — it has become active.
          used: sub.usedAt != null,
        };
  },
});

/**
 * Operator console — full subscriber registry with recoverable pass codes.
 * Requires the terminal operator's email + passphrase (verified server-side).
 */
export const listSubscribers = query({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const rows = await ctx.db.query("subscribers").order("desc").collect();
    return Promise.all(
      rows.map(async (sub) => {
        let passCode: string | null = null;
        if (typeof sub.passCodeEncrypted === "string" && sub.passCodeEncrypted.length > 0) {
          try {
            passCode = await decryptSecret(sub.passCodeEncrypted);
          } catch {
            passCode = null;
          }
        }
        let permitCode: string | null = null;
        if (typeof sub.permitCodeEncrypted === "string" && sub.permitCodeEncrypted.length > 0) {
          try {
            permitCode = await decryptSecret(sub.permitCodeEncrypted);
          } catch {
            permitCode = null;
          }
        }
        return {
          email: sub.email,
          status: sub.status ?? "active",
          blockedReason: sub.blockedReason ?? null,
          subscribedAt: sub.subscribedAt,
          codeUpdatedAt: sub.codeUpdatedAt ?? sub.subscribedAt,
          expiresAt: expiresAtOf(sub),
          expired: isExpired(sub),
          // True once the code was used to unlock the landing page — it has
          // become ACTIVE and can never be regenerated for this email.
          usedAt: sub.usedAt ?? null,
          used: sub.usedAt != null,
          passCode,
          permitCode,
          permitCodeExpiresAt: sub.permitCodeExpiresAt ?? null,
          permitCodeUsedAt: sub.permitCodeUsedAt ?? null,
          permitCodeUsed: sub.permitCodeUsedAt != null,
          liveTradeLimitPerDay: sub.liveTradeLimitPerDay ?? 10,
          liveTradesUsedToday: sub.liveTradesUsedToday ?? 0,
          liveTradesResetDate: sub.liveTradesResetDate ?? null,
          subscriptionPlan: sub.subscriptionPlan ?? "free",
          subscriptionExpiryAt: sub.subscriptionExpiryAt ?? null,
          subscriptionStartedAt: sub.subscriptionStartedAt ?? null,
          _id: sub._id,
        };
      }),
    );
  },
});

/**
 * Block or unblock a subscriber's pass code. Blocked codes can no longer
 * unlock the landing page. Optional `reason` records why the operator acted
 * (infringement of rules, suspected abuse, …). Operator-authorized.
 * Runs as an ACTION so the notice to the subscriber can actually be mailed
 * (persistence happens in `internal.subscriptionSend._setSubscriberStatusCore`).
 */
export const setSubscriberStatus = action({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    status: v.union(v.literal("active"), v.literal("blocked")),
    reason: v.optional(v.string()),
  },
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: boolean; status: "active" | "blocked" }> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._setSubscriberStatusCore,
      args,
    );
    // Notify the SUBSCRIBER directly — the mail channel + mailbox log record
    // every suspension / restoration so affected users are never left guessing.
    const delivered = await trySendCodeEmail({
      to: res.to,
      code: res.status === "blocked" ? "ACCESS_BLOCKED" : "ACCESS_RESTORED",
      appName: res.subject,
    });
    await ctx.runMutation(
      internal.subscriptionSend._markSubscriptionDelivered,
      { mailboxId: res.mailboxId, delivered },
    );
    // Mirror the management action to EVERY operator channel simultaneously —
    // both default operator emails + the WhatsApp chat link — so the operator
    // always has the full trail outside the console.
    const opTargets = await ctx.runQuery(internal.operator._operatorEmails, {});
    const opSubject =
      res.status === "blocked"
        ? `BINARY AI — subscriber BLOCKED: ${res.to}`
        : `BINARY AI — subscriber RESTORED: ${res.to}`;
    const opBody = `Subscriber ${res.to} was ${res.status === "blocked" ? "blocked" : "restored"} by the terminal operator.\n${res.subject}`;
    for (const to of opTargets.emails) {
      await trySendTextEmail({ to, subject: opSubject, text: opBody });
    }
    await sendWhatsAppMessage(`🔔 ${opSubject}\n\n${opBody}`);
    return { ok: true, status: res.status };
  },
});

/**
 * Issue a fresh random pass code for a subscriber. The old code stops
 * working immediately (its hash is replaced); the new code is stored
 * (hash + encrypted) and delivered to the terminal operator AND the
 * subscriber. Operator-authorized. Action — mails both recipients
 * (persistence happens in `internal.subscriptionSend._regenerateSubscriberCodeCore`).
 */
export const regenerateSubscriberCode = action({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: boolean; passCode: string }> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._regenerateSubscriberCodeCore,
      args,
    );
    for (const operatorMail of res.operatorMails) {
      const delivered = await trySendCodeEmail({
        to: operatorMail.to,
        code: res.passCode,
        appName: operatorMail.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: operatorMail.mailboxId, delivered },
      );
    }
    const deliveredSub = await trySendCodeEmail({
      to: res.subscriberMail.to,
      code: res.passCode,
      appName: res.subscriberMail.subject,
    });
    await ctx.runMutation(
      internal.subscriptionSend._markSubscriptionDelivered,
      { mailboxId: res.subscriberMail.mailboxId, delivered: deliveredSub },
    );
    // WhatsApp chat link — the new pass code rides there alongside both
    // operator inboxes and the subscriber's own email.
    await sendWhatsAppMessage(
      `🔑 New BINARY AI pass code issued for ${res.subscriberMail.to}:\n\n${res.passCode}`,
    );
    return { ok: true, passCode: res.passCode };
  },
});

/**
 * OPERATOR TRIGGER "send" — forwards the stored unique pass code DIRECTLY to
 * a single subscriber's email address, but ONLY while it has NOT expired.
 * Blocked subscribers are refused; expired codes are refused outright (the
 * operator must issue a fresh one first). Once a subscriber uses a code to
 * unlock the landing page it becomes ACTIVE — the code itself can still be
 * re-sent (it is their own code) but no replacement can ever be generated.
 * Runs as an ACTION so the mail can actually be sent (persistence happens in
 * `internal.subscriptionSend._sendSubscriberCodeCore`). Operator-authorized.
 */
export const sendSubscriberCode = action({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: boolean; delivered: boolean }> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._sendSubscriberCodeCore,
      args,
    );
    const delivered = await trySendCodeEmail({
      to: res.to,
      code: res.passCode,
      appName: res.subject,
    });
    await ctx.runMutation(
      internal.subscriptionSend._markSubscriptionDelivered,
      { mailboxId: res.mailboxId, delivered },
    );
    // Operator-end mirror — the forwarded code is ALSO delivered to BOTH
    // default operator emails so the operator always has it on every channel
    // (email policy stays intact: the subscriber-bound mail keeps the app's
    // own sender, no third-party label in the from header).
    const opTargets = await ctx.runQuery(internal.operator._operatorEmails, {});
    const opSubject = `BINARY AI — pass code forwarded to ${res.to}`;
    for (const to of opTargets.emails) {
      await trySendCodeEmail({ to, code: res.passCode, appName: opSubject });
    }
    // WhatsApp chat link — the forwarded pass code is pushed there too.
    await sendWhatsAppMessage(
      `🔑 BINARY AI pass code for ${res.to}:\n\n${res.passCode}`,
    );
    return { ok: true, delivered };
  },
});

/**
 * OPERATOR TRIGGER — re-sends the pass code to EVERY subscribed email
 * address, one subscriber at a time. Blocked subscribers are skipped; expired
 * codes are auto-refreshed with a fresh 72-hour window. Every delivery is
 * logged in the mailbox for the audit log, and the result summary (total /
 * sent / failed / skipped) is returned to the console. Operator-authorized.
 * Runs as an ACTION so the bulk mail can actually be sent (queueing happens
 * in `internal.subscriptionSend._queuePasscodeResends`).
 */
export const triggerSendPasscodes = action({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (ctx, {
    operatorEmail,
    operatorPassphrase,
  }): Promise<{
    ok: boolean;
    total: number;
    sent: number;
    failed: number;
    skipped: number;
  }> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._queuePasscodeResends,
      { operatorEmail, operatorPassphrase },
    );
    let sent = 0;
    let failed = 0;
    for (const mail of res.queued) {
      const delivered = await trySendCodeEmail({
        to: mail.to,
        code: mail.passCode,
        appName: mail.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: mail.mailboxId, delivered },
      );
      if (delivered) sent += 1;
      else failed += 1;
    }
    // Operator-end mirror — the bulk summary lands on BOTH default operator
    // emails too (app's own sender, no policy impact).
    const opTargets = await ctx.runQuery(internal.operator._operatorEmails, {});
    const opSubject = `BINARY AI — bulk pass-code send summary (${sent} delivered, ${failed} failed, ${res.skipped} skipped of ${res.total})`;
    for (const to of opTargets.emails) {
      await trySendTextEmail({ to, subject: opSubject, text: opSubject });
    }
    // WhatsApp chat link — one compact summary per bulk run.
    await sendWhatsAppMessage(
      `📬 BINARY AI bulk pass-code send — ${sent} delivered, ${failed} failed, ${res.skipped} skipped (${res.total} total).`,
    );
    return { ok: true, total: res.total, sent, failed, skipped: res.skipped };
  },
});

/**
 * Operator audit log — a readable history of every outbound delivery
 * (subscription requests with optional payment-confirmation attachments,
 * block/unblock notices, regenerated + bulk-sent pass codes) from the
 * backend mailbox. Newest first, capped at the latest 200 entries.
 * Requires the terminal operator's email + passphrase (verified server-side).
 */
export const listAuditLog = query({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const rows = await ctx.db.query("operatorMailbox").order("desc").take(200);
    const out: Array<{
      id: string;
      kind: string;
      to: string;
      subject: string;
      body: string;
      delivered: boolean;
      createdAt: number;
      attachmentStorageId: string | null;
      attachmentName: string | null;
      attachmentType: string | null;
      // Unconfirmed routed-ticket reminders get their ticket context joined
      // in — which broker, what ticket, and the per-broker delay that was in
      // effect when the cron emailed (actual elapsed routing→reminder).
      route?: {
        broker: string;
        brokerLabel: string;
        direction: "BUY" | "SELL";
        pair: string;
        amount: number;
        routedAt: number;
        remindedAt: number;
        delayMinutesUsed: number;
      };
    }> = [];
    for (const mail of rows) {
      const base = {
        id: mail._id,
        kind: mail.kind,
        to: mail.to,
        subject: mail.subject,
        body: mail.body,
        delivered: mail.delivered ?? false,
        createdAt: mail.createdAt,
        attachmentStorageId: mail.attachmentStorageId ?? null,
        attachmentName: mail.attachmentName ?? null,
        attachmentType: mail.attachmentType ?? null,
      };
      if (mail.kind !== "route-reminder" || mail.routeId == null) {
        out.push(base);
        continue;
      }
      const route = await ctx.db.get(mail.routeId);
      if (!route) {
        out.push(base);
        continue;
      }
      const remindedAt = route.remindedAt ?? mail.createdAt;
      out.push({
        ...base,
        route: {
          broker: route.broker,
          brokerLabel: route.brokerLabel,
          direction: route.direction,
          pair: route.pair,
          amount: route.amount,
          routedAt: route.routedAt,
          remindedAt,
          delayMinutesUsed: Math.round(
            (remindedAt - route.routedAt) / 60_000,
          ),
        },
      });
    }
    return out;
  },
});

/**
 * OPERATOR VIEW — pending payment receipts ("Send a passcode" flow). Lists
 * every stored payment-confirmation upload with its review status so the
 * operator can confirm (issues + emails the pass code), reject or delete it
 * from the backend. Requires the terminal operator's credentials
 * (verified server-side).
 */
export const listPaymentReceipts = query({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const rows = await ctx.db
      .query("operatorMailbox")
      .order("desc")
      .take(200);
    return rows
      .filter((row) => row.kind === "subscription-payment")
      .map((row) => ({
        id: row._id,
        subscriberEmail: row.subscriberEmail ?? null,
        subject: row.subject,
        body: row.body,
        attachmentName: row.attachmentName ?? null,
        attachmentType: row.attachmentType ?? null,
        paymentStatus: row.paymentStatus ?? "pending",
        createdAt: row.createdAt,
        delivered: row.delivered ?? false,
      }));
  },
});

// ─── PERMIT CODE MANAGEMENT (operator console) ─────────────────────────

/**
 * BLOCK a subscriber's permit code.
 */
export const blockPermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    await ctx.db.patch(sub._id, {
      status: "blocked",
      blockedReason: args.reason ?? "Permit code blocked by operator",
    });
    return { ok: true };
  },
});

/**
 * UNBLOCK a subscriber's permit code.
 */
export const unblockPermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    await ctx.db.patch(sub._id, {
      status: "active",
      blockedReason: undefined,
    });
    return { ok: true };
  },
});

/**
 * CHANGE a subscriber's permit code — generates a new random permit code.
 */
export const changePermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    const newPermitCode = generatePassCode();
    await ctx.db.patch(sub._id, {
      permitCodeHash: await hashPassCode(newPermitCode),
      permitCodeEncrypted: await encryptSecret(newPermitCode),
      permitCodeExpiresAt: Date.now() + PASS_CODE_TTL_MS,
      permitCodeUsedAt: undefined,
    });
    return { ok: true, permitCode: newPermitCode };
  },
});

/**
 * DELETE a subscriber's permit code.
 */
export const deletePermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    await ctx.db.patch(sub._id, {
      permitCodeHash: undefined,
      permitCodeEncrypted: undefined,
      permitCodeExpiresAt: undefined,
      permitCodeUsedAt: undefined,
    });
    return { ok: true };
  },
});

/**
 * UPDATE a subscriber's permit code — generates a new one.
 */
export const updatePermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    const newPermitCode = generatePassCode();
    await ctx.db.patch(sub._id, {
      permitCodeHash: await hashPassCode(newPermitCode),
      permitCodeEncrypted: await encryptSecret(newPermitCode),
      permitCodeExpiresAt: Date.now() + PASS_CODE_TTL_MS,
      permitCodeUsedAt: undefined,
    });
    return { ok: true, permitCode: newPermitCode };
  },
});

/**
 * SEND a subscriber's permit code to their email.
 */
export const sendPermitCode = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    if (!sub.permitCodeEncrypted) return { ok: false, error: "No permit code" };
    if (sub.permitCodeExpiresAt && Date.now() > sub.permitCodeExpiresAt) {
      return { ok: false, error: "Permit code expired" };
    }
    const permitCode = await decryptSecret(sub.permitCodeEncrypted);
    return { ok: true, permitCode };
  },
});

/**
 * INCREASE a subscriber's broker connection limit.
 */
export const increaseBrokerLimit = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    await ctx.db.patch(sub._id, {
      brokerConnectionLimit: Math.max(1, args.limit),
    });
    return { ok: true };
  },
});

// ─── SUBSCRIPTION PLAN MANAGEMENT ──────────────────────────────────────

/**
 * Available subscription plans. "free" = no expiry. Paid plans start the
 * countdown from the moment the operator assigns the plan.
 */
export type SubscriptionPlan = "free" | "1month" | "2month" | "3month" | "4month" | "6month" | "1year";
export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = ["free", "1month", "2month", "3month", "4month", "6month", "1year"];

/** Convert a plan id to milliseconds of duration. "free" = Infinity. */
function planDurationMs(plan: SubscriptionPlan): number {
  switch (plan) {
    case "free": return Infinity;
    case "1month": return 30 * 24 * 60 * 60 * 1000;
    case "2month": return 60 * 24 * 60 * 60 * 1000;
    case "3month": return 90 * 24 * 60 * 60 * 1000;
    case "4month": return 120 * 24 * 60 * 60 * 1000;
    case "6month": return 180 * 24 * 60 * 60 * 1000;
    case "1year": return 365 * 24 * 60 * 60 * 1000;
  }
}

/** Human-readable label for a plan. */
export function subscriptionPlanLabel(plan: SubscriptionPlan | undefined | null): string {
  switch (plan) {
    case "free": return "Free";
    case "1month": return "1 Month";
    case "2month": return "2 Months";
    case "3month": return "3 Months";
    case "4month": return "4 Months";
    case "6month": return "6 Months";
    case "1year": return "1 Year";
    default: return "—";
  }
}

/**
 * OPERATOR SETS SUBSCRIPTION PLAN — assigns a plan to a subscriber,
 * computing the expiry timestamp. "free" removes the expiry. The
 * operator can override at any time (e.g. upgrade from 1month to 6month).
 * Operator-authorized.
 */
export const setSubscriptionPlan = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    plan: v.union(
      v.literal("free"),
      v.literal("1month"),
      v.literal("2month"),
      v.literal("3month"),
      v.literal("4month"),
      v.literal("6month"),
      v.literal("1year"),
    ),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    const now = Date.now();
    const duration = planDurationMs(args.plan);
    const expiryAt = isFinite(duration) ? now + duration : undefined;
    await ctx.db.patch(sub._id, {
      subscriptionPlan: args.plan,
      subscriptionExpiryAt: expiryAt,
      subscriptionStartedAt: now,
    });
    return {
      ok: true,
      plan: args.plan,
      expiryAt: expiryAt ?? null,
      startedAt: now,
    };
  },
});

/**
 * OPERATOR RENEWS / EXTENDS subscription — adds duration from NOW on top
 * of the existing expiry (or from today if already expired). Useful when
 * a subscriber re-subscribes for another cycle.
 */
export const renewSubscription = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    plan: v.union(
      v.literal("1month"),
      v.literal("2month"),
      v.literal("3month"),
      v.literal("4month"),
      v.literal("6month"),
      v.literal("1year"),
    ),
  },
  handler: async (ctx, args) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      args.operatorEmail,
      args.operatorPassphrase,
    );
    if (!authorized) throw new Error("Unauthorized.");
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    if (sub === null) throw new Error("Subscriber not found.");
    const now = Date.now();
    const duration = planDurationMs(args.plan);
    // Extend from current expiry if still valid; from now if already expired.
    const base = sub.subscriptionExpiryAt && sub.subscriptionExpiryAt > now
      ? sub.subscriptionExpiryAt
      : now;
    const expiryAt = base + duration;
    await ctx.db.patch(sub._id, {
      subscriptionPlan: args.plan,
      subscriptionExpiryAt: expiryAt,
      subscriptionStartedAt: sub.subscriptionStartedAt ?? now,
    });
    return {
      ok: true,
      plan: args.plan,
      expiryAt,
    };
  },
});

/**
 * Query: check if a subscriber's subscription is currently active.
 * "free" = always active. Paid plans = active until expiry.
 * Expired subscribers must re-subscribe for the operator to issue a new plan.
 */
export const checkSubscriptionAccess = query({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(email)))
      .first();
    if (sub === null) return { hasAccess: false, reason: "not_found" } as const;
    if (sub.status === "blocked") return { hasAccess: false, reason: "blocked" } as const;
    // Free plan = unlimited access.
    if (!sub.subscriptionPlan || sub.subscriptionPlan === "free") {
      return {
        hasAccess: true,
        plan: "free" as const,
        expiryAt: null,
        daysRemaining: null,
      } as const;
    }
    // Paid plan — check expiry.
    if (sub.subscriptionExpiryAt && Date.now() > sub.subscriptionExpiryAt) {
      return {
        hasAccess: false,
        reason: "expired" as const,
        plan: sub.subscriptionPlan,
        expiryAt: sub.subscriptionExpiryAt,
      } as const;
    }
    const msRemaining = (sub.subscriptionExpiryAt ?? 0) - Date.now();
    return {
      hasAccess: true,
      plan: sub.subscriptionPlan,
      expiryAt: sub.subscriptionExpiryAt ?? null,
      daysRemaining: Math.max(0, Math.floor(msRemaining / (24 * 60 * 60 * 1000))),
    } as const;
  },
});

// ─── END PERMIT CODE MANAGEMENT ────────────────────────────────────────

/**
 * BACKEND CONFIRM TRIGGER — the terminal operator confirms a payment receipt
 * in the backend. This is the ONLY moment a "Send a passcode" subscriber
 * receives their unique pass code: the trigger emails it DIRECTLY to that
 * email. No code is ever emailed to a subscriber at submit time — only after
 * this backend confirmation. Runs as an ACTION so the outbound mail is
 * allowed (persistence happens in `internal.subscriptionSend._confirmPaymentCore`).
 * Operator-authorized.
 */
export const confirmPayment = action({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    mailboxId: v.id("operatorMailbox"),
  },
  // Explicit return type keeps the api-graph inference acyclic.
  handler: async (ctx, {
    operatorEmail,
    operatorPassphrase,
    mailboxId,
  }): Promise<{ ok: boolean; passCode: string; delivered: boolean }> => {
    const res = await ctx.runMutation(
      internal.subscriptionSend._confirmPaymentCore,
      { operatorEmail, operatorPassphrase, mailboxId },
    );
    if (res.alreadyConfirmed) {
      return { ok: true, passCode: res.passCode, delivered: true };
    }
    let delivered = false;
    if (res.to !== null && res.mailboxId !== null) {
      delivered = await trySendCodeEmail({
        to: res.to,
        code: res.passCode,
        appName: res.subject ?? "Your BINARY AI subscriber pass code",
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: res.mailboxId, delivered },
      );
    }
    // The freshly generated pass code is ALSO mirrored to EVERY operator
    // channel (both default emails + WhatsApp chat link) — consistent with
    // every other code delivery, the operator always has it.
    const opTargets = await ctx.runQuery(internal.operator._operatorEmails, {});
    const opSubject = `BINARY AI — pass code issued after payment confirmation (${res.to ?? "subscriber"})`;
    for (const to of opTargets.emails) {
      await trySendCodeEmail({ to, code: res.passCode, appName: opSubject });
    }
    await sendWhatsAppMessage(`🔑 ${opSubject}\n\nPass code: ${res.passCode}`);
    return { ok: true, passCode: res.passCode, delivered };
  },
});

/**
 * Reject a payment receipt — the pass code is never issued and the file is
 * kept for the audit trail (marked rejected). Operator-only.
 */
export const rejectPayment = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    mailboxId: v.id("operatorMailbox"),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, mailboxId }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const row = await ctx.db.get(mailboxId);
    if (row === null || row.kind !== "subscription-payment") {
      throw new Error("Payment receipt not found.");
    }
    await ctx.db.patch(mailboxId, { paymentStatus: "rejected" });
    return { ok: true };
  },
});

/**
 * Delete a payment receipt — the uploaded confirmation file is purged from
 * Convex storage and the row is marked deleted (kept for the audit trail).
 * Operator-only.
 */
export const deletePayment = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    mailboxId: v.id("operatorMailbox"),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, mailboxId }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const row = await ctx.db.get(mailboxId);
    if (row === null || row.kind !== "subscription-payment") {
      throw new Error("Payment receipt not found.");
    }
    if (row.attachmentStorageId) {
      await ctx.storage.delete(row.attachmentStorageId);
    }
    await ctx.db.patch(mailboxId, {
      paymentStatus: "deleted",
      attachmentStorageId: undefined,
      attachmentName: undefined,
      attachmentType: undefined,
    });
    return { ok: true };
  },
});

/** Send a one-time verification code to the subscriber's email after passcode validation. */
export const sendSubscriberOtp = mutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const normalized = normalizeEmail(email);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (!sub) throw new Error("Subscriber not found.");

    // Generate a 6-digit OTP
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const codeHash = await hashPassCode(code);
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    await ctx.db.patch(sub._id, {
      otpHash: codeHash,
      otpExpiresAt: expiresAt,
      otpUsedAt: undefined,
    });

    // Send OTP via email — trySendCodeEmail formats a branded OTP email.
    await trySendCodeEmail({
      to: normalized,
      code,
      appName: "BINARY AI",
    }).catch(() => {});

    return { ok: true };
  },
});

/** Verify the subscriber's OTP code after passcode validation. */
export const verifySubscriberOtp = mutation({
  args: { email: v.string(), code: v.string() },
  handler: async (ctx, { email, code }) => {
    const normalized = normalizeEmail(email);
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (!sub) return { ok: false, reason: "Subscriber not found." };
    if (!sub.otpHash) return { ok: false, reason: "No OTP was sent." };
    if (sub.otpExpiresAt && sub.otpExpiresAt < Date.now()) {
      return { ok: false, reason: "OTP has expired. Request a new one." };
    }
    const valid = await safeEqualHex(
      await hashPassCode(code.trim()),
      sub.otpHash,
    );
    if (!valid) return { ok: false, reason: "Invalid verification code." };

    // Mark OTP as used
    await ctx.db.patch(sub._id, { otpUsedAt: Date.now() });
    return { ok: true };
  },
});

// ---------------------------------------------------------------------------
// Live feed daily trade limit — subscriber-only cap on the live feed.
// Simulated + demo feeds are always unlimited for everyone.
// ---------------------------------------------------------------------------

/**
 * Set the daily live feed trade limit for a subscriber. Operator-only.
 * The limit defaults to 10 and can be raised to any positive integer.
 */
export const setSubscriberLiveTradeLimit = mutation({
  args: {
    subscriberId: v.id("subscribers"),
    limit: v.number(),
  },
  handler: async (ctx, { subscriberId, limit }) => {
    // Only the operator may change limits.
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const email = (user.email ?? "").toLowerCase();
    const opDoc = await ctx.db.query("terminalOperator").first();
    if (!opDoc) throw new Error("Operator not configured.");
    let isOp = false;
    try {
      if (opDoc.emailEncrypted) {
        const stored = await decryptSecret(opDoc.emailEncrypted);
        if (stored.toLowerCase() === email) isOp = true;
      }
      if (!isOp && opDoc.secondaryEmailEncrypted) {
        const sec = await decryptSecret(opDoc.secondaryEmailEncrypted);
        if (sec.toLowerCase() === email) isOp = true;
      }
    } catch { /* ignore */ }
    if (!isOp) throw new Error("Operator only.");
    if (limit < 0) throw new Error("Limit must be a positive number.");
    const sub = await ctx.db.get(subscriberId);
    if (!sub) throw new Error("Subscriber not found.");
    await ctx.db.patch(subscriberId, { liveTradeLimitPerDay: limit });
    return { ok: true };
  },
});

/**
 * Get the live trade status for the current subscriber.
 * Returns limit, used, remaining, and resetDate.
 */
export const getSubscriberLiveTradeStatus = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    const email = (user.email ?? "").toLowerCase();
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    if (!sub) return null; // operator — no limit
    const today = new Date().toISOString().slice(0, 10);
    let used = sub.liveTradesUsedToday ?? 0;
    let resetDate = sub.liveTradesResetDate;
    if (resetDate !== today) {
      used = 0;
      resetDate = today;
    }
    const limit = sub.liveTradeLimitPerDay ?? 10;
    return { limit, used, remaining: Math.max(0, limit - used), resetDate };
  },
});
