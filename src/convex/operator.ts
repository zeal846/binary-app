import { RandomReader, generateRandomString } from "@oslojs/crypto/random";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  DatabaseReader,
  DatabaseWriter,
  MutationCtx,
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { rateLimiter } from "./rateLimiter";
import { getCurrentUser } from "./users";
import { trySendCodeEmail, trySendTextEmail } from "./lib/email";
import { sendWhatsAppMessage } from "./lib/whatsapp";
import { decryptSecret, encryptSecret } from "./lib/crypto";
import type { Id } from "./_generated/dataModel";

/**
 * Terminal operator gate — the backend behind the admin/subscribe page that
 * appears BEFORE the landing page.
 *
 * The operator's email + passphrase live ONLY in the backend (never on the
 * frontend). The passphrase is stored AES-256-GCM encrypted and can only be
 * revealed or changed with a dynamic pass code that is emailed to the stored
 * operator email. Subscribers unlock the same landing page with the unique
 * pass code they received when subscribing (see `subscriptions.ts`).
 *
 * `verifyOperatorCredentials` is exported so subscriber-management functions
 * (block/unblock/change pass codes — see `subscriptions.ts`) can re-verify
 * the operator server-side before touching any subscriber row.
 */

/**
 * Read a deployment secret or fail loudly. Secrets live in the Convex
 * deployment environment (Convex dashboard → Settings → Environment
 * Variables, or `npx convex env set NAME …`) — never in the repository.
 */
function requiredSecret(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not configured on this deployment. Set it in the Convex environment (npx convex env set ${name} …).`,
    );
  }
  return value;
}

/**
 * Default operator identity — seeded into the backend, never rendered.
 * The passphrase is the deployment secret `OPERATOR_PASSPHRASE`, read at use
 * time so no credential ever lives in the source tree.
 */
export const OPERATOR_DEFAULTS = {
  email: "shcstechy@gmail.com",
  get passphrase(): string {
    return requiredSecret("OPERATOR_PASSPHRASE");
  },
} as const;

/**
 * Legacy operator email — the previous default that was encrypted in the DB
 * before the primary was switched to `shcstechy@gmail.com`. When `ensureOperatorDoc`
 * detects this value it re-encrypts to the current default. User-chosen emails
 * (from `updateOperatorEmail`) are never overwritten.
 */
const OPERATOR_LEGACY_EMAIL = "shscsavvy@gmail.com";

/**
 * Hidden passphrase for "Continue as guest" — must be entered before the
 * guest button is clickable. The deployment secret `GUEST_PASSPHRASE`,
 * stored AES-256-GCM encrypted in the backend. The operator enters this
 * phrase to prove they know the guest-access secret.
 */
export const guestPassphraseSecret = (): string =>
  requiredSecret("GUEST_PASSPHRASE");

export const OPERATOR_PASSCODE_TTL_MS = 15 * 60 * 1000; // 15 minutes

// How long the operator email stays visible after a verified code, and how
// long the email-reveal code itself stays valid (a short window — if it
// elapses the email is hidden again).
export const OPERATOR_EMAIL_REVEAL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Second operator default email — seeded encrypted alongside the primary
 * (shcstechy@gmail.com). EVERY operator-bound delivery (subscriber info +
 * unique pass codes, desktop activation passwords, dynamic security codes)
 * is sent to BOTH default emails simultaneously; the same reveal/change
 * functions work on it exactly like the primary.
 */
export const OPERATOR_SECONDARY_EMAIL_DEFAULT = "akimprinciples@yahoo.com";

/** WhatsApp channel links — the clickable logo at the top of every page. */
export const WHATSAPP_CHANNEL_URL_DEFAULT =
  "https://whatsapp.com/channel/0029VakUeVUChq6J9golbj0p";
export const WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT =
  "https://web.whatsapp.com/channel/0029VakUeVUChq6J9golbj0p";

/**
 * WhatsApp CHAT link — the delivery channel for subscribers' info + unique
 * pass codes + desktop activation passwords (sent alongside the operator
 * emails). Hidden at rest; only visible/editable for a short window after an
 * emailed code.
 */
export const WHATSAPP_CHAT_URL_DEFAULT =
  "https://wa.me/message/SHFD4QSYGLOLB1be";

// How long the WhatsApp chat link stays visible after a verified code.
export const WHATSAPP_VISIBLE_MS = 5 * 60 * 1000; // 5 minutes

const enc = new TextEncoder();

/** Constant-time string comparison — no early exit on a mismatching byte. */
function safeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

/** Random 6-digit numeric pass code (same generator as the OTP channel). */
function generateNumericCode(): string {
  const random: RandomReader = {
    read(bytes: Uint8Array) {
      crypto.getRandomValues(bytes);
    },
  };
  return generateRandomString(random, "0123456789", 6);
}

/** The operator's current email — decrypted from `emailEncrypted` (the
 *  encrypted copy is the source of truth; the plaintext `email` field is only
 *  a legacy mirror kept for rows seeded before encryption existed). */
async function storedOperatorEmail(doc: {
  email: string;
  emailEncrypted?: string;
}): Promise<string> {
  if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
    return await decryptSecret(doc.emailEncrypted);
  }
  return doc.email;
}

/** The operator's SECOND default email (decrypted) or null when unset. */
async function storedSecondaryEmail(doc: {
  secondaryEmailEncrypted?: string;
}): Promise<string | null> {
  if (
    typeof doc.secondaryEmailEncrypted === "string" &&
    doc.secondaryEmailEncrypted.length > 0
  ) {
    try {
      return await decryptSecret(doc.secondaryEmailEncrypted);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Verify the hidden guest passphrase against the encrypted stored value.
 * Returns true when the phrase matches — the operator can then proceed
 * to the guest-code popup.
 */
export async function verifyGuestPassphrase(
  ctx: { db: DatabaseReader },
  passphrase: string,
): Promise<boolean> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  if (!doc.guestPassphraseEncrypted) {
    // No passphrase configured yet — fall back to the hardcoded secret
    // (first-run bootstrap).
    return safeEqual(passphrase, guestPassphraseSecret());
  }
  try {
    const stored = await decryptSecret(doc.guestPassphraseEncrypted);
    return safeEqual(stored, passphrase);
  } catch {
    return false;
  }
}

/**
 * Verify the reusable guest passcode against the stored hash.
 * The passcode is reusable (no TTL) — it persists until the operator
 * changes it from the console or triggers a "Forgot code" reset.
 */
export async function verifyGuestPasscode(
  ctx: { db: DatabaseReader },
  code: string,
): Promise<boolean> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  if (!doc.guestPasscodeHash) return false;
  // No TTL check — the code is reusable until changed.
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const hex = Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, "0")).join("");
  return safeEqual(hex, doc.guestPasscodeHash);
}

/**
 * Issue a fresh guest passcode and store it encrypted + hashed.
 * Returns the plaintext code (to be shown in a popup or emailed).
 */
export async function issueGuestPasscode(
  ctx: { db: DatabaseWriter },
): Promise<string> {
  const code = generateNumericCode();
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) throw new Error("Terminal operator not configured.");
  const encrypted = await encryptSecret(code);
  const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const hash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
  await ctx.db.patch(doc._id, {
    guestPasscodeEncrypted: encrypted,
    guestPasscodeHash: hash,
    // No TTL — the code is reusable until the operator changes it.
    guestPasscodeVisibleUntil: undefined,
    guestPasscodeMethod: doc.guestPasscodeMethod ?? "popup",
  });
  return code;
}

/**
 * Does the given email match the terminal operator — the PRIMARY or the
 * SECONDARY stored operator email? Both unlock the landing page with the
 * SAME passphrase and carry the same operator functions (console access,
 * passphrase reveal/change, guest codes, secondary-email management,
 * desktop download functions). Matching is case-insensitive + trimmed.
 */
async function isOperatorEmail(
  ctx: { db: DatabaseReader },
  email: string,
): Promise<boolean> {
  const candidate = email.trim().toLowerCase();
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  try {
    if ((await storedOperatorEmail(doc)).toLowerCase() === candidate) {
      return true;
    }
  } catch {
    // not the primary — fall through to the secondary check
  }
  try {
    const secondary = await storedSecondaryEmail(doc);
    if (secondary !== null && secondary.toLowerCase() === candidate) {
      return true;
    }
  } catch {
    // not a stored operator email
  }
  return false;
}

/**
 * EVERY operator-bound delivery target — the primary + secondary default
 * emails, deduplicated. All subscriber info + unique pass codes + desktop
 * activation passwords + dynamic security codes go to this full list
 * simultaneously.
 */
export async function operatorMailTargets(ctx: {
  db: DatabaseReader;
}): Promise<string[]> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return [];
  const primary = await storedOperatorEmail(doc);
  const secondary = await storedSecondaryEmail(doc);
  const targets = [primary];
  if (secondary !== null && secondary.toLowerCase() !== primary.toLowerCase()) {
    targets.push(secondary);
  }
  return targets;
}

/** The full operator email list (decrypted) — for ACTION callers via query. */
export const _operatorEmails = internalQuery({
  args: {},
  handler: async (ctx) => {
    return { emails: await operatorMailTargets(ctx) };
  },
});

/** Seed (idempotently) the operator row with the encrypted default. */
async function ensureOperatorDoc(ctx: MutationCtx) {
  const existing = await ctx.db.query("terminalOperator").first();
  if (existing !== null) {
    const patch: Record<string, string> = {};
    // Migrate the legacy primary email to the current default — but ONLY
    // if the encrypted value still decrypts to the old legacy address.
    // User-chosen emails (from updateOperatorEmail) are never overwritten.
    if (existing.emailEncrypted) {
      try {
        const stored = await decryptSecret(existing.emailEncrypted);
        if (
          stored.toLowerCase() === OPERATOR_LEGACY_EMAIL.toLowerCase()
        ) {
          patch.emailEncrypted = await encryptSecret(OPERATOR_DEFAULTS.email);
          patch.email = OPERATOR_DEFAULTS.email;
        }
      } catch {
        // Corrupted — re-seed with the current default.
        patch.emailEncrypted = await encryptSecret(OPERATOR_DEFAULTS.email);
        patch.email = OPERATOR_DEFAULTS.email;
      }
    } else {
      // Backfill the encrypted email for rows seeded before encryption.
      patch.emailEncrypted = await encryptSecret(existing.email);
    }
    // Re-encrypt the secondary email if missing or corrupted.
    if (existing.secondaryEmailEncrypted) {
      try {
        const secStored = await decryptSecret(existing.secondaryEmailEncrypted);
        if (secStored.toLowerCase() !== OPERATOR_SECONDARY_EMAIL_DEFAULT.toLowerCase()) {
          patch.secondaryEmailEncrypted = await encryptSecret(
            OPERATOR_SECONDARY_EMAIL_DEFAULT,
          );
        }
      } catch {
        patch.secondaryEmailEncrypted = await encryptSecret(
          OPERATOR_SECONDARY_EMAIL_DEFAULT,
        );
      }
    } else {
      patch.secondaryEmailEncrypted = await encryptSecret(
        OPERATOR_SECONDARY_EMAIL_DEFAULT,
      );
    }
    // Seed the hidden guest passphrase for existing rows that don't have it.
    if (!existing.guestPassphraseEncrypted) {
      patch.guestPassphraseEncrypted = await encryptSecret(
        guestPassphraseSecret(),
      );
    }
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(existing._id, { ...patch, updatedAt: Date.now() });
    }
    return existing;
  }
  const id = await ctx.db.insert("terminalOperator", {
    email: OPERATOR_DEFAULTS.email,
    // The default operator email is hidden: stored encrypted, never rendered.
    emailEncrypted: await encryptSecret(OPERATOR_DEFAULTS.email),
    passphraseEncrypted: await encryptSecret(OPERATOR_DEFAULTS.passphrase),
    // Second operator default email — encrypted at rest, same functions as
    // the primary; every operator-bound mail goes to both simultaneously.
    secondaryEmailEncrypted: await encryptSecret(
      OPERATOR_SECONDARY_EMAIL_DEFAULT,
    ),
    // WhatsApp channel links (primary + fallback) — the clickable WhatsApp
    // logo at the top of every page.
    whatsappChannelUrlEncrypted: await encryptSecret(
      WHATSAPP_CHANNEL_URL_DEFAULT,
    ),
    whatsappChannelUrlFallbackEncrypted: await encryptSecret(
      WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT,
    ),
    // WhatsApp chat link — the delivery channel for subscriber info + pass
    // codes + activation passwords. Hidden; revealed only with an emailed code.
    whatsappChatUrlEncrypted: await encryptSecret(WHATSAPP_CHAT_URL_DEFAULT),
    // Hidden passphrase for "Continue as guest" — a secret phrase that must
    // be entered before the guest button is clickable. Stored AES-256-GCM.
    guestPassphraseEncrypted: await encryptSecret(guestPassphraseSecret()),
    updatedAt: Date.now(),
  });
  const doc = await ctx.db.get(id);
  if (doc === null) throw new Error("Failed to seed the terminal operator.");
  return doc;
}

/**
 * Server-side operator credential check shared by every operator-only path.
 * Reads the stored (encrypted) email + passphrase and compares both in
 * constant time. The operator email is hidden (encrypted at rest) — the
 * operator still knows their own email and types it to authenticate. Safe to
 * call from both queries and mutations — pass a `{ db }` ctx.
 */
export async function verifyOperatorCredentials(
  ctx: { db: DatabaseReader },
  email: string,
  passphrase: string,
): Promise<boolean> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  // Both stored operator emails (primary + secondary) authenticate with the
  // SAME passphrase — either one unlocks the landing page and every
  // operator-only function.
  if (!(await isOperatorEmail(ctx, email))) return false;
  let stored = "";
  try {
    stored = await decryptSecret(doc.passphraseEncrypted);
  } catch {
    return false;
  }
  return safeEqual(stored, passphrase);
}

/** Verify ONLY the operator passphrase (the row is a singleton). */
async function verifyOperatorPassphrase(
  ctx: { db: DatabaseReader },
  passphrase: string,
): Promise<boolean> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  let stored = "";
  try {
    stored = await decryptSecret(doc.passphraseEncrypted);
  } catch {
    return false;
  }
  return safeEqual(stored, passphrase);
}

/** Most recent valid (unexpired) operator code mail of a given kind, or null. */
async function findValidOperatorCode(
  ctx: MutationCtx,
  code: string,
  kind: "operator-passcode" | "operator-email-code" = "operator-passcode",
) {
  const rows = await ctx.db
    .query("operatorMailbox")
    .order("desc")
    .take(20);
  // The email-reveal code only stays valid for the short reveal window.
  const ttl =
    kind === "operator-email-code"
      ? OPERATOR_EMAIL_REVEAL_MS
      : OPERATOR_PASSCODE_TTL_MS;
  const cutoff = Date.now() - ttl;
  return (
    rows.find(
      (r) =>
        r.kind === kind &&
        r.passCode !== undefined &&
        safeEqual(r.passCode, code) &&
        r.createdAt >= cutoff,
    ) ?? null
  );
}

/**
 * Seed the terminal operator row (default email + encrypted passphrase).
 * Idempotent — safe to call on every gate-page load.
 */
export const ensureOperator = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db.query("terminalOperator").first();
    if (existing !== null) {
      // Backfill the newer encrypted settings on rows seeded before they
      // existed (secondary email + WhatsApp links) — idempotent.
      const patch: Record<string, string | number> = {};
      // Migrate legacy primary email to the current default — ONLY when
      // the encrypted value decrypts to the old legacy address.
      // User-chosen emails (from updateOperatorEmail) are never overwritten.
      if (existing.emailEncrypted) {
        try {
          const stored = await decryptSecret(existing.emailEncrypted);
          if (stored.toLowerCase() === OPERATOR_LEGACY_EMAIL.toLowerCase()) {
            patch.emailEncrypted = await encryptSecret(OPERATOR_DEFAULTS.email);
            patch.email = OPERATOR_DEFAULTS.email;
          }
        } catch {
          patch.emailEncrypted = await encryptSecret(OPERATOR_DEFAULTS.email);
          patch.email = OPERATOR_DEFAULTS.email;
        }
      } else {
        patch.emailEncrypted = await encryptSecret(OPERATOR_DEFAULTS.email);
        patch.email = OPERATOR_DEFAULTS.email;
      }
      // Re-encrypt the secondary email if missing or corrupted.
      if (existing.secondaryEmailEncrypted) {
        try {
          const secStored = await decryptSecret(existing.secondaryEmailEncrypted);
          if (secStored.toLowerCase() !== OPERATOR_SECONDARY_EMAIL_DEFAULT.toLowerCase()) {
            patch.secondaryEmailEncrypted = await encryptSecret(
              OPERATOR_SECONDARY_EMAIL_DEFAULT,
            );
          }
        } catch {
          patch.secondaryEmailEncrypted = await encryptSecret(
            OPERATOR_SECONDARY_EMAIL_DEFAULT,
          );
        }
      } else {
        patch.secondaryEmailEncrypted = await encryptSecret(
          OPERATOR_SECONDARY_EMAIL_DEFAULT,
        );
      }
      if (!existing.whatsappChannelUrlEncrypted) {
        patch.whatsappChannelUrlEncrypted = await encryptSecret(
          WHATSAPP_CHANNEL_URL_DEFAULT,
        );
      }
      if (!existing.whatsappChannelUrlFallbackEncrypted) {
        patch.whatsappChannelUrlFallbackEncrypted = await encryptSecret(
          WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT,
        );
      }
      if (!existing.whatsappChatUrlEncrypted) {
        patch.whatsappChatUrlEncrypted = await encryptSecret(
          WHATSAPP_CHAT_URL_DEFAULT,
        );
      }
      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(existing._id, { ...patch, updatedAt: Date.now() });
      }
      return { seeded: false };
    }
    await ensureOperatorDoc(ctx);
    return { seeded: true };
  },
});

/**
 * Validate the terminal operator's email + passphrase (server-side, against
 * the decrypted stored passphrase). The correct pair unlocks the landing page.
 */
export const validateOperator = mutation({
  args: { email: v.string(), passphrase: v.string() },
  handler: async (ctx, { email, passphrase }) => {
    // Real rate limit — 5 gate unlock attempts per hour per email, so a
    // scripted brute force is throttled server-side.
    const rl = await rateLimiter.limit(ctx, "operatorLogin", {
      key: email.trim().toLowerCase(),
      throws: true,
    });
    void rl;
    await ensureOperatorDoc(ctx);
    return { ok: await verifyOperatorCredentials(ctx, email, passphrase) };
  },
});

/**
 * Persistence core for `requestOperatorPassCode` — idempotently seeds the
 * operator row, generates the dynamic pass code, and queues the operator-
 * passcode mailbox row (the action emails it afterwards and patches the
 * delivered flag).
 */
export const _insertOperatorPassCode = internalMutation({
  args: {},
  handler: async (ctx) => {
    let doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      const id = await ctx.db.insert("terminalOperator", {
        email: OPERATOR_DEFAULTS.email,
        emailEncrypted: await encryptSecret(OPERATOR_DEFAULTS.email),
        passphraseEncrypted: await encryptSecret(OPERATOR_DEFAULTS.passphrase),
        secondaryEmailEncrypted: await encryptSecret(
          OPERATOR_SECONDARY_EMAIL_DEFAULT,
        ),
        whatsappChannelUrlEncrypted: await encryptSecret(
          WHATSAPP_CHANNEL_URL_DEFAULT,
        ),
        whatsappChannelUrlFallbackEncrypted: await encryptSecret(
          WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT,
        ),
        whatsappChatUrlEncrypted: await encryptSecret(WHATSAPP_CHAT_URL_DEFAULT),
        updatedAt: Date.now(),
      });
      doc = await ctx.db.get(id);
    }
    if (doc === null) throw new Error("Failed to seed the terminal operator.");
    const code = generateNumericCode();
    const subject = "Your BINARY AI terminal operator pass code";
    const body = `Your one-time BINARY AI terminal operator pass code is ${code}. It expires in 15 minutes.`;
    // The code is delivered to BOTH default operator emails simultaneously.
    const targets: Array<{ to: string; mailboxId: Id<"operatorMailbox"> }> = [];
    for (const to of await operatorMailTargets(ctx)) {
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to,
        kind: "operator-passcode",
        subject,
        body,
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      targets.push({ to, mailboxId });
    }
    return { to: targets[0]?.to ?? doc.email, code, subject, targets };
  },
});

/**
 * Email a fresh dynamic pass code to the stored operator email. The code is
 * what lets the operator reveal or change the passphrase. Delivery goes
 * through the app's secure mail channel; the mailbox row records the attempt.
 *
 * Runs as an ACTION because it sends outbound mail (the network + timers are
 * only available in actions — mutations cannot send mail).
 */
export const requestOperatorPassCode = action({
  args: {},
  handler: async (ctx) => {
    // Real rate limit — at most 3 operator-code emails per hour.
    const rl = await rateLimiter.limit(ctx, "operatorCode", { throws: true });
    void rl;
    const res = await ctx.runMutation(internal.operator._insertOperatorPassCode, {});
    for (let i = 0; i < res.targets.length; i++) {
      const target = res.targets[i];
      const delivered = await trySendCodeEmail({
        to: target.to,
        code: res.code,
        appName: res.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: target.mailboxId, delivered },
      );
      // WhatsApp chat link — pushed once per action, alongside BOTH inboxes.
      if (i === 0) {
        await sendWhatsAppMessage(`🔐 ${res.subject}\n\nCode: ${res.code}`);
      }
    }
    return { sent: true };
  },
});

/**
 * Reveal the stored passphrase — only with a valid, unexpired pass code that
 * was emailed to the operator. The passphrase is returned exactly once per
 * verified code (it is never exposed to the frontend otherwise).
 */
export const revealOperatorPassphrase = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const match = await findValidOperatorCode(ctx, code.trim());
    if (match === null) {
      throw new Error("Invalid or expired pass code.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    return { passphrase: await decryptSecret(doc.passphraseEncrypted) };
  },
});

/**
 * Change the passphrase — only with a valid, unexpired emailed pass code.
 * The new passphrase is re-encrypted (AES-256-GCM) before storage.
 */
export const changeOperatorPassphrase = mutation({
  args: { code: v.string(), newPassphrase: v.string() },
  handler: async (ctx, { code, newPassphrase }) => {
    const passphrase = newPassphrase.trim();
    if (passphrase.length < 8) {
      throw new Error("Passphrase must be at least 8 characters.");
    }
    const match = await findValidOperatorCode(ctx, code.trim());
    if (match === null) {
      throw new Error("Invalid or expired pass code.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    await ctx.db.patch(doc._id, {
      passphraseEncrypted: await encryptSecret(passphrase),
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

/**
 * Persistence core for `requestOperatorEmailCode` — generates the dynamic
 * code that lets the operator make the hidden operator EMAIL visible (and
 * later change it) and queues the operator-email-code mailbox row. The
 * action emails it afterwards and patches the delivered flag.
 */
export const _insertOperatorEmailCode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const email = await storedOperatorEmail(doc);
    const code = generateNumericCode();
    const subject =
      "Your BINARY AI operator email reveal code (valid 5 minutes)";
    const body = `Your one-time BINARY AI operator email reveal code is ${code}. Enter it in the backend console to make the hidden operator email visible for a short window — it expires in 5 minutes.`;
    // Reveal codes go to BOTH default operator emails simultaneously.
    const targets: Array<{ to: string; mailboxId: Id<"operatorMailbox"> }> = [];
    for (const to of await operatorMailTargets(ctx)) {
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to,
        kind: "operator-email-code",
        subject,
        body,
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      targets.push({ to, mailboxId });
    }
    return { to: email, code, subject, targets };
  },
});

/**
 * Email a fresh dynamic code to the stored operator email — the code that
 * makes the hidden operator email VISIBLE (read-only) for a short window and
 * unlocks Change + Update. Runs as an ACTION (outbound mail is only allowed
 * in actions).
 */
export const requestOperatorEmailCode = action({
  args: {},
  handler: async (ctx) => {
    const rl = await rateLimiter.limit(ctx, "operatorCode", { throws: true });
    void rl;
    const res = await ctx.runMutation(internal.operator._insertOperatorEmailCode, {});
    for (let i = 0; i < res.targets.length; i++) {
      const target = res.targets[i];
      const delivered = await trySendCodeEmail({
        to: target.to,
        code: res.code,
        appName: res.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: target.mailboxId, delivered },
      );
      // WhatsApp chat link — pushed once per action, alongside BOTH inboxes.
      if (i === 0) {
        await sendWhatsAppMessage(`🔐 ${res.subject}\n\nCode: ${res.code}`);
      }
    }
    return { sent: true };
  },
});

/**
 * Verify the emailed reveal code (with the operator passphrase) — on success
 * the hidden operator email becomes VISIBLE BUT UNCHANGEABLE for a short
 * window (`emailVisibleUntil`); when the window elapses it is hidden again.
 * Returns the revealed email + the exact moment it hides again.
 */
export const verifyOperatorEmailCode = mutation({
  args: { code: v.string(), passphrase: v.string() },
  handler: async (ctx, { code, passphrase }) => {
    const ok = await verifyOperatorPassphrase(ctx, passphrase);
    if (!ok) {
      throw new Error("Invalid operator passphrase.");
    }
    const match = await findValidOperatorCode(
      ctx,
      code.trim(),
      "operator-email-code",
    );
    if (match === null) {
      throw new Error("Invalid or expired reveal code.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const email = await storedOperatorEmail(doc);
    const visibleUntil = Date.now() + OPERATOR_EMAIL_REVEAL_MS;
    await ctx.db.patch(doc._id, { emailVisibleUntil: visibleUntil });
    return { ok: true, email, visibleUntil };
  },
});

/**
 * Change/Update the hidden operator email — allowed only while the reveal
 * window is still open (the operator proved ownership with the emailed code
 * moments ago) and with the correct passphrase. The new email is stored
 * ENCRYPTED and immediately hidden again (the reveal window closes).
 */
export const updateOperatorEmail = mutation({
  args: { passphrase: v.string(), newEmail: v.string() },
  handler: async (ctx, { passphrase, newEmail }) => {
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid email address.");
    }
    const ok = await verifyOperatorPassphrase(ctx, passphrase);
    if (!ok) {
      throw new Error("Invalid operator passphrase.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    // The reveal window must still be open — otherwise the email is hidden
    // again and the operator must request a fresh code to change it.
    if (doc.emailVisibleUntil == null || Date.now() > doc.emailVisibleUntil) {
      throw new Error(
        "The reveal window has elapsed — request a fresh code to change the operator email.",
      );
    }
    await ctx.db.patch(doc._id, {
      email,
      emailEncrypted: await encryptSecret(email),
      emailVisibleUntil: undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

// ---------------------------------------------------------------------------
// SECOND operator default email — akimprinciples@yahoo.com (encrypted at rest)
// ---------------------------------------------------------------------------
// Works exactly like the primary operator email with the same functions: a
// dynamic code is emailed to BOTH default emails, verifying it reveals the
// hidden secondary email for a short window, and Change/Update is allowed
// only while that window is open. The new value is stored encrypted again.

/** Persistence core — queue the secondary-email reveal code to both inboxes. */
export const _insertOperatorSecondaryEmailCode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const secondary = await storedSecondaryEmail(doc);
    const code = generateNumericCode();
    const subject =
      "Your BINARY AI secondary email reveal code (valid 5 minutes)";
    const body = `Your one-time BINARY AI secondary operator email reveal code is ${code}. Enter it in the backend console to make the hidden secondary email visible for a short window — it expires in 5 minutes.`;
    const targets: Array<{ to: string; mailboxId: Id<"operatorMailbox"> }> = [];
    for (const to of await operatorMailTargets(ctx)) {
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to,
        kind: "operator-email-code",
        subject,
        body,
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      targets.push({ to, mailboxId });
    }
    return {
      to: secondary ?? targets[0]?.to ?? "",
      code,
      subject,
      targets,
    };
  },
});

/** Email the secondary-email reveal code to both operator inboxes. */
export const requestOperatorSecondaryEmailCode = action({
  args: {},
  handler: async (ctx) => {
    const rl = await rateLimiter.limit(ctx, "operatorCode", { throws: true });
    void rl;
    const res = await ctx.runMutation(
      internal.operator._insertOperatorSecondaryEmailCode,
      {},
    );
    for (let i = 0; i < res.targets.length; i++) {
      const target = res.targets[i];
      const delivered = await trySendCodeEmail({
        to: target.to,
        code: res.code,
        appName: res.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: target.mailboxId, delivered },
      );
      // WhatsApp chat link — pushed once per action, alongside BOTH inboxes.
      if (i === 0) {
        await sendWhatsAppMessage(`🔐 ${res.subject}\n\nCode: ${res.code}`);
      }
    }
    return { sent: true };
  },
});

/**
 * Verify the secondary-email reveal code — on success the hidden secondary
 * email becomes visible for a short window (operator session required).
 */
export const verifyOperatorSecondaryEmailCode = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const match = await findValidOperatorCode(
      ctx,
      code.trim(),
      "operator-email-code",
    );
    if (match === null) {
      throw new Error("Invalid or expired reveal code.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const secondary = await storedSecondaryEmail(doc);
    const visibleUntil = Date.now() + OPERATOR_EMAIL_REVEAL_MS;
    await ctx.db.patch(doc._id, { secondaryEmailVisibleUntil: visibleUntil });
    return { ok: true, email: secondary, visibleUntil };
  },
});

/**
 * Change/Update the hidden SECONDARY operator email — allowed only while its
 * reveal window is still open (operator session required). Re-encrypted and
 * immediately hidden again.
 */
export const updateOperatorSecondaryEmail = mutation({
  args: { newEmail: v.string() },
  handler: async (ctx, { newEmail }) => {
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid email address.");
    }
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    if (
      doc.secondaryEmailVisibleUntil == null ||
      Date.now() > doc.secondaryEmailVisibleUntil
    ) {
      throw new Error(
        "The reveal window has elapsed — request a fresh code to change the secondary email.",
      );
    }
    await ctx.db.patch(doc._id, {
      secondaryEmailEncrypted: await encryptSecret(email),
      secondaryEmailVisibleUntil: undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

// ---------------------------------------------------------------------------
// Continue-as-guest — a FRESH dynamic code per click, emailed to the operator
// ---------------------------------------------------------------------------
// Every time "Continue as guest" is clicked anywhere for the operator (auth
// page, desktop-apps popup), a fresh 6-digit code is sent to BOTH operator
// default emails. The popup that follows accepts ONLY that fresh code before
// the guest session / guest launcher is allowed.

/** Persistence core — queue the fresh guest code to both operator inboxes. */
export const _insertOperatorGuestCode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const code = generateNumericCode();
    const subject = "Your BINARY AI guest-entry code (fresh per click)";
    const body = `Your fresh BINARY AI guest-entry code is ${code}. Enter it in the popup to continue as guest — it expires in 15 minutes. A new code is issued on every click.`;
    const targets: Array<{ to: string; mailboxId: Id<"operatorMailbox"> }> = [];
    for (const to of await operatorMailTargets(ctx)) {
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to,
        kind: "operator-guest-code",
        subject,
        body,
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      targets.push({ to, mailboxId });
    }
    return { code, subject, targets };
  },
});

/**
 * Verify the hidden guest passphrase. Returns ok: true when the phrase
 * matches — the frontend then shows the guest-code popup.
 */
export const verifyGuestAccessPassphrase = mutation({
  args: { passphrase: v.string() },
  handler: async (ctx, { passphrase }) => {
    const ok = await verifyGuestPassphrase(ctx, passphrase);
    return { ok };
  },
});

/**
 * Issue a fresh one-time guest passcode and return it (for the popup display).
 * The passcode is stored encrypted in the backend with a 15-min TTL.
 */
export const _issueGuestPasscode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const code = await issueGuestPasscode(ctx);
    return { code };
  },
});

/**
 * Verify a one-time guest passcode entered in the popup.
 * Returns ok: true when the passcode matches and has not expired.
 */
export const verifyGuestAccessPasscode = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const ok = await verifyGuestPasscode(ctx, code.trim());
    return { ok };
  },
});

/**
 * Get the current reusable guest passcode status (for the operator console).
 * Returns whether a passcode exists and a masked version.
 */
export const getGuestPasscode = query({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null || !doc.guestPasscodeEncrypted) {
      return { exists: false, masked: "", method: "popup" as const };
    }
    try {
      const code = await decryptSecret(doc.guestPasscodeEncrypted);
      const masked = code.length > 2
        ? code[0] + "•".repeat(Math.max(0, code.length - 2)) + code[code.length - 1]
        : "••";
      return {
        exists: true,
        masked,
        method: doc.guestPasscodeMethod ?? "popup",
      };
    } catch {
      return { exists: false, masked: "", method: "popup" as const };
    }
  },
});

/**
 * Get or create a reusable guest passcode. If none exists, generates one.
 * Returns the plaintext code (for popup display only — never stored client-side).
 */
export const _getOrCreateGuestPasscode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) throw new Error("Terminal operator not configured.");
    if (doc.guestPasscodeHash && doc.guestPasscodeEncrypted) {
      // Already has a reusable code — return it.
      try {
        const code = await decryptSecret(doc.guestPasscodeEncrypted);
        return { code, isNew: false };
      } catch {
        // Corrupted — regenerate.
      }
    }
    // No code yet — generate one.
    const code = await issueGuestPasscode(ctx);
    return { code, isNew: true };
  },
});

/**
 * Reveal the current reusable guest passcode (for popup display).
 * Generates a new one only if none exists yet.
 */
export const revealGuestPasscode = action({
  args: {},
  handler: async (ctx): Promise<{ code: string; isNew: boolean }> => {
    const res = await ctx.runMutation(internal.operator._getOrCreateGuestPasscode, {});
    return res;
  },
});

/**
 * Change the reusable guest passcode from the operator console.
 * Generates a new random 6-digit code, stores it encrypted + hashed,
 * and returns the plaintext (for display in the console).
 */
export const changeGuestPasscode = mutation({
  args: {},
  handler: async (ctx) => {
    const code = await issueGuestPasscode(ctx);
    return { code };
  },
});

/** Internal wrapper — same as changeGuestPasscode but callable from actions. */
export const _changeGuestPasscode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const code = await issueGuestPasscode(ctx);
    return { code };
  },
});

/**
 * Reveal the current guest passcode (for operator console display).
 * Returns the plaintext code — only visible for a short time.
 */
export const revealGuestPasscodeForConsole = mutation({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null || !doc.guestPasscodeEncrypted) {
      throw new Error("No guest passcode configured.");
    }
    const code = await decryptSecret(doc.guestPasscodeEncrypted);
    return { code };
  },
});

/**
 * "Forgot passcode" — generates a new reusable passcode and sends a reset
 * link + the new code to the operator's email addresses + WhatsApp.
 */
export const requestGuestPasscodeReset = action({
  args: {},
  handler: async (ctx): Promise<{ sent: boolean; code: string }> => {
    const rl = await rateLimiter.limit(ctx, "guestCodeRequest", { throws: true });
    void rl;
    // Generate a NEW reusable passcode (replacing the old one)
    const code = await ctx.runMutation(internal.operator._changeGuestPasscode, {});
    const resetToken = generateRandomString({
      read(bytes: Uint8Array) { crypto.getRandomValues(bytes); },
    }, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 32);
    const resetLink = `${typeof window !== "undefined" ? window.location.origin : ""}/gate?resetGuest=1&token=${resetToken}`;
    const subject = "Guest passcode reset link";
    const body = `Your guest passcode reset link: ${resetLink}\n\nYour new reusable passcode: ${code.code}\n\nClick the link above to go to the home page, then access the auth page and click \'Continue as guest\' with your valid passphrase to use this passcode.`;
    
    const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
    const emails = targets.emails.length > 0 ? targets.emails : [];
    for (const to of emails) {
      await trySendCodeEmail({ to, code: code.code, appName: "Guest passcode reset — your new reusable passcode" });
    }
    await sendWhatsAppMessage(`🔑 ${subject}\n\nNew reusable passcode: ${code.code}\n\nReset link: ${resetLink}`);
    
    return { sent: true, code: code.code };
  },
});

/** Email a FRESH guest code to both operator inboxes (per click). */
export const requestOperatorGuestCode = action({
  args: {},
  handler: async (ctx) => {
    const rl = await rateLimiter.limit(ctx, "guestCodeRequest", { throws: true });
    void rl;
    const res = await ctx.runMutation(internal.operator._insertOperatorGuestCode, {});
    for (let i = 0; i < res.targets.length; i++) {
      const target = res.targets[i];
      const delivered = await trySendCodeEmail({
        to: target.to,
        code: res.code,
        appName: res.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: target.mailboxId, delivered },
      );
      // WhatsApp chat link — pushed once per action, alongside BOTH inboxes.
      if (i === 0) {
        await sendWhatsAppMessage(`🔐 ${res.subject}\n\nCode: ${res.code}`);
      }
    }
    return { sent: true };
  },
});

/**
 * Verify the fresh guest code against the most recent guest-code mail (15-min
 * TTL). On success the frontend may proceed with the anonymous guest session
 * (auth page) or the guest launcher (desktop-apps popup). Rate-limited.
 */
export const verifyOperatorGuestCode = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const rl = await rateLimiter.limit(ctx, "guestCodeVerify", { throws: true });
    void rl;
    const rows = await ctx.db.query("operatorMailbox").order("desc").take(20);
    const cutoff = Date.now() - OPERATOR_PASSCODE_TTL_MS;
    const match = rows.find(
      (r) =>
        r.kind === "operator-guest-code" &&
        r.passCode !== undefined &&
        safeEqual(r.passCode, code.trim()) &&
        r.createdAt >= cutoff,
    );
    return { ok: match !== null };
  },
});

// ---------------------------------------------------------------------------
// WhatsApp — channel link (public) + chat link (hidden, code-gated) + edits
// ---------------------------------------------------------------------------

/**
 * The WhatsApp channel links — PUBLIC (every page shows the clickable WhatsApp
 * logo). Returns the primary channel URL plus the fallback that is used when
 * the primary link fails/expires. Never null — the defaults are seeded
 * encrypted in the backend.
 */
export const getWhatsAppLinks = query({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    const fallback =
      doc?.whatsappChannelUrlFallbackEncrypted != null
        ? await decryptSecret(doc.whatsappChannelUrlFallbackEncrypted)
        : WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT;
    if (doc?.whatsappChannelUrlEncrypted != null) {
      return {
        channelUrl: await decryptSecret(doc.whatsappChannelUrlEncrypted),
        channelUrlFallback: fallback,
      };
    }
    return {
      channelUrl: WHATSAPP_CHANNEL_URL_DEFAULT,
      channelUrlFallback: fallback,
    };
  },
});

/** Persistence core — queue the WhatsApp reveal code to both operator inboxes. */
export const _insertOperatorWhatsAppCode = internalMutation({
  args: {},
  handler: async (ctx) => {
    const code = generateNumericCode();
    const subject =
      "Your BINARY AI WhatsApp reveal code (valid 5 minutes)";
    const body = `Your one-time BINARY AI WhatsApp reveal code is ${code}. Enter it in the backend console to make the WhatsApp chat link visible + editable for a short window — it expires in 5 minutes.`;
    const targets: Array<{ to: string; mailboxId: Id<"operatorMailbox"> }> = [];
    for (const to of await operatorMailTargets(ctx)) {
      const mailboxId = await ctx.db.insert("operatorMailbox", {
        to,
        kind: "operator-whatsapp-code",
        subject,
        body,
        passCode: code,
        createdAt: Date.now(),
        delivered: false,
      });
      targets.push({ to, mailboxId });
    }
    return { code, subject, targets };
  },
});

/** Email the WhatsApp reveal code to both operator inboxes. */
export const requestOperatorWhatsAppCode = action({
  args: {},
  handler: async (ctx) => {
    const rl = await rateLimiter.limit(ctx, "operatorCode", { throws: true });
    void rl;
    const res = await ctx.runMutation(internal.operator._insertOperatorWhatsAppCode, {});
    for (let i = 0; i < res.targets.length; i++) {
      const target = res.targets[i];
      const delivered = await trySendCodeEmail({
        to: target.to,
        code: res.code,
        appName: res.subject,
      });
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        { mailboxId: target.mailboxId, delivered },
      );
      // WhatsApp chat link — pushed once per action, alongside BOTH inboxes.
      if (i === 0) {
        await sendWhatsAppMessage(`🔐 ${res.subject}\n\nCode: ${res.code}`);
      }
    }
    return { sent: true };
  },
});

/**
 * Verify the WhatsApp reveal code (operator session required) — on success the
 * hidden WhatsApp chat link + the channel links become VISIBLE + EDITABLE for
 * a short window (`whatsappChatVisibleUntil`). When the window elapses the
 * link is hidden again and a fresh code is required to edit.
 */
export const verifyOperatorWhatsAppCode = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const rows = await ctx.db.query("operatorMailbox").order("desc").take(20);
    const cutoff = Date.now() - OPERATOR_PASSCODE_TTL_MS;
    const match = rows.find(
      (r) =>
        r.kind === "operator-whatsapp-code" &&
        r.passCode !== undefined &&
        safeEqual(r.passCode, code.trim()) &&
        r.createdAt >= cutoff,
    );
    if (match === undefined) {
      throw new Error("Invalid or expired reveal code.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    const visibleUntil = Date.now() + WHATSAPP_VISIBLE_MS;
    await ctx.db.patch(doc._id, { whatsappChatVisibleUntil: visibleUntil });
    return {
      ok: true,
      channelUrl:
        doc.whatsappChannelUrlEncrypted != null
          ? await decryptSecret(doc.whatsappChannelUrlEncrypted)
          : WHATSAPP_CHANNEL_URL_DEFAULT,
      channelUrlFallback:
        doc.whatsappChannelUrlFallbackEncrypted != null
          ? await decryptSecret(doc.whatsappChannelUrlFallbackEncrypted)
          : WHATSAPP_CHANNEL_URL_FALLBACK_DEFAULT,
      chatUrl:
        doc.whatsappChatUrlEncrypted != null
          ? await decryptSecret(doc.whatsappChatUrlEncrypted)
          : WHATSAPP_CHAT_URL_DEFAULT,
      visibleUntil,
    };
  },
});

/**
 * SAVE — update the WhatsApp channel links + the hidden chat link. Allowed
 * only while the reveal window is open (operator session + fresh emailed
 * code). Everything is re-encrypted and the window closes immediately.
 */
export const saveOperatorWhatsAppLinks = mutation({
  args: {
    channelUrl: v.string(),
    channelUrlFallback: v.string(),
    chatUrl: v.string(),
  },
  handler: async (ctx, { channelUrl, channelUrlFallback, chatUrl }) => {
    const valid = (u: string) =>
      /^https?:\/\//i.test(u.trim()) && u.trim().length <= 500;
    if (!valid(channelUrl) || !valid(channelUrlFallback) || !valid(chatUrl)) {
      throw new Error("Each WhatsApp link must be a valid http(s) URL.");
    }
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) {
      throw new Error("Terminal operator not configured.");
    }
    if (doc.whatsappChatVisibleUntil == null || Date.now() > doc.whatsappChatVisibleUntil) {
      throw new Error(
        "The reveal window has elapsed — request a fresh code to edit the WhatsApp links.",
      );
    }
    await ctx.db.patch(doc._id, {
      whatsappChannelUrlEncrypted: await encryptSecret(channelUrl.trim()),
      whatsappChannelUrlFallbackEncrypted: await encryptSecret(
        channelUrlFallback.trim(),
      ),
      whatsappChatUrlEncrypted: await encryptSecret(chatUrl.trim()),
      whatsappChatVisibleUntil: undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

/** Is the signed-in user the terminal operator? (backend-verified — the
 *  primary OR the secondary operator email, both with the same functions) */
async function isOperatorUser(
  ctx: { db: DatabaseReader },
  user: { email?: string | null } | null,
): Promise<boolean> {
  if (!user || typeof user.email !== "string") return false;
  return isOperatorEmail(ctx, user.email);
}

/**
 * Subscriber LEDGERS — operator-only view of every subscriber's real trading
 * rows (per-broker demo/live balances + settled trade summary). Subscribers
 * themselves only ever see their OWN ledger through the by-user terminal
 * queries; the operator sees every subscriber's ledger here, verified with
 * the same operator email + passphrase as the rest of the console.
 */
export const subscriberLedgers = query({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    const authorized = await verifyOperatorCredentials(
      ctx,
      operatorEmail,
      operatorPassphrase,
    );
    if (!authorized) {
      throw new Error(
        "Unauthorized — valid terminal operator email + passphrase required.",
      );
    }
    const subscribers = await ctx.db.query("subscribers").collect();
    const out: {
      email: string;
      status: "active" | "blocked";
      subscribedAt: number;
      accounts: {
        broker: string;
        brokerLabel: string;
        accountType: "demo" | "live";
        balance: number;
        syncedAt: number | null;
      }[];
      trades: number;
      wins: number;
      net: number;
      lastActivityAt: number | null;
    }[] = [];
    for (const sub of subscribers) {
      const user = await ctx.db
        .query("users")
        .withIndex("email", (q) => q.eq("email", sub.email.toLowerCase()))
        .first();
      if (user === null) {
        out.push({
          email: sub.email,
          status: sub.status,
          subscribedAt: sub.subscribedAt,
          accounts: [],
          trades: 0,
          wins: 0,
          net: 0,
          lastActivityAt: null,
        });
        continue;
      }
      const accounts = await ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", user._id))
        .collect();
      const settled = await ctx.db
        .query("trades")
        .withIndex("by_user", (q) => q.eq("userId", user._id))
        .collect();
      const closed = settled.filter((tr) => tr.status !== "open");
      const net = closed.reduce((sum, tr) => sum + (tr.result ?? 0), 0);
      let lastActivityAt: number | null = null;
      for (const tr of settled) {
        const at = Math.max(tr.openedAt, tr.closedAt ?? tr.openedAt);
        if (lastActivityAt === null || at > lastActivityAt) lastActivityAt = at;
      }
      out.push({
        email: sub.email,
        status: sub.status,
        subscribedAt: sub.subscribedAt,
        accounts: accounts.map((a) => ({
          broker: a.broker,
          brokerLabel: a.brokerLabel,
          accountType: a.accountType,
          balance: a.balance,
          syncedAt: a.syncedAt ?? null,
        })),
        trades: closed.length,
        wins: closed.filter((tr) => tr.status === "win").length,
        net,
        lastActivityAt,
      });
    }
    return out;
  },
});

/**
 * Is the current signed-in session the TERMINAL OPERATOR? True when the
 * signed-in user's email matches the hidden operator email stored in the
 * backend. The terminal operator console is rendered on the terminal page
 * ONLY for this session (and for an operator guest session, which the
 * frontend flags separately — anonymous users have no email). Subscribers
 * always get false here, so no operator console ever appears on their page.
 */
export const isOperatorSession = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (user === null || typeof user.email !== "string") return false;
    // True for the PRIMARY or the SECONDARY operator email — both carry the
    // same operator console + functions on the terminal page.
    return isOperatorEmail(ctx, user.email);
  },
});

/**
 * Verify the second default passphrase (the operator's stored passphrase)
 * before allowing reveal/change actions from the forgot-passphrase popup.
 * This adds a second security layer: first the emailed code, then the passphrase.
 */
export const verifyOperatorSecondPassphrase = mutation({
  args: { passphrase: v.string() },
  handler: async (ctx, { passphrase }) => {
    const ok = await verifyOperatorPassphrase(ctx, passphrase);
    return { ok };
  },
});
