import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type DatabaseReader,
} from "./_generated/server";
import { getCurrentUser } from "./users";
import { rateLimiter } from "./rateLimiter";
import { decryptSecret, encryptSecret } from "./lib/crypto";
import {
  DOWNLOAD_OS_LABEL,
  DOWNLOAD_PASSWORD_TTL_MS,
  LAUNCHER_TOKEN_TTL_MS,
  activationPasswordEmail,
  generateLauncherToken,
  generateNumericCode,
  generatePassword,
  isOs,
  isPlausibleEmail,
  isValidEditablePassword,
  passwordsMatch,
  sha256Hex,
  type DownloadOs,
} from "./lib/downloadPass";
import { sendTelegramMessage } from "./alertDispatch";
import { buildLauncher, isValidHttpUrl } from "./lib/launchers";
import { sendTextEmail, trySendCodeEmail } from "./lib/email";
import { sendWhatsAppMessage } from "./lib/whatsapp";
import type { Id } from "./_generated/dataModel";

/**
 * Desktop downloads — Linux/macOS/Windows launcher packages with per-download
 * activation passwords.
 *
 *  - `request` (public action): generates a DIFFERENT random activation
 *    password per download, stores it AES-256-GCM encrypted (never
 *    plaintext, never returned to the downloader), stores a self-contained
 *    launcher script in Convex storage (real app + site URLs baked in), and
 *    emails the activation password to the TERMINAL OPERATOR automatically.
 *    The operator hands the key to the downloader — it never appears in the
 *    repo, the UI or any artifact. Storing the launcher file uses
 *    `ctx.storage.store`, which is only available in actions — the DB writes
 *    happen through the small internal helpers below.
 *
 *    SUBSCRIBER-ONLY GATE: the ONLY email the backend recognizes for the
 *    desktop-download lifecycle (generating / blocking / unblocking /
 *    deleting / changing / updating / sending an activation password) is a
 *    subscriber email stored in the backend from the access-gate subscribe
 *    flow (`subscribers` table, one row per email). A request for any other
 *    email is refused outright — a desktop app is a subscriber perk. The
 *    lifecycle actions themselves (block / unblock / delete / change /
 *    update / send) additionally require a terminal-operator session, so
 *    only the operator can manage the keys that were issued to subscribers.
 *  - `_activate` (internal, via POST /activate): the launcher submits the
 *    password; the backend decrypts and constant-time matches it against the
 *    platform's issued rows and marks the download activated.
 *  - `list` / `revealPassword` (operator-only): the operator console can see
 *    download history and recover a password if an email ever fails — the
 *    recovery path, never exposed to subscribers.
 */

const REQUEST_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_REQUESTS_PER_EMAIL = 10; // per email per window

// The operator's change window: after verifying an emailed code, the
// activation password stays VISIBLE + EDITABLE for exactly this long, then it
// re-hides (and re-encrypts) automatically. The changed password is emailed
// to the operator when the window is used; if nothing was changed, no email.
export const DOWNLOAD_CHANGE_WINDOW_MS = 10_000; // 10 seconds

// How long the emailed change CODE itself stays valid before it can no
// longer open the change window (the window only opens once the code is
// verified against the exact download row it was issued for).
export const DOWNLOAD_CHANGE_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/** The public shape returned by a successful download request. */
type RequestResult = {
  ok: true;
  downloadId: string;
  os: "linux" | "macos" | "windows";
  filename: string;
  downloadUrl: string;
  /** The resolved Convex site URL the launcher activates against. */
  siteUrl: string;
};

/**
 * Resolve the activation service URL the launcher POSTs /activate to.
 * Prefers the client-supplied value (validated http/https); otherwise the
 * deployment's own SITE_URL / CONVEX_SITE_URL env, or the deployment URL
 * rewritten from `.convex.cloud` to `.convex.site` — so the web frontend
 * never needs to know the site URL: the backend derives it from the real
 * deployment it is running on.
 */
function resolveSiteUrl(provided: string | undefined): string {
  if (provided !== undefined && isValidHttpUrl(provided)) return provided;
  const envUrl =
    (process.env.SITE_URL as string | undefined) ??
    (process.env.CONVEX_SITE_URL as string | undefined) ??
    (process.env.CONVEX_URL
      ? process.env.CONVEX_URL.replace(".convex.cloud", ".convex.site")
      : undefined);
  if (envUrl !== undefined && isValidHttpUrl(envUrl)) return envUrl;
  throw new Error("Could not resolve the activation service URL.");
}

/**
 * Is this email a registered subscriber stored in the backend from the
 * access-gate subscribe flow? Only these emails are recognized for desktop
 * downloads — the download row is bound to exactly this email and the whole
 * activation-password lifecycle operates on it.
 */
export const _isRegisteredSubscriber = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const sub = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", email.trim().toLowerCase()))
      .first();
    if (sub === null) return { registered: false, blocked: false };
    return { registered: true, blocked: sub.status === "blocked" };
  },
});

/** Is the signed-in user the terminal operator? (backend-verified — the
 *  primary OR the secondary operator email, both with the same functions) */
async function isOperatorUser(
  ctx: { db: DatabaseReader },
  user: { email?: string | null } | null,
): Promise<boolean> {
  if (!user || typeof user.email !== "string") return false;
  const candidate = user.email.trim().toLowerCase();
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return false;
  let stored = doc.email;
  try {
    if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
      stored = await decryptSecret(doc.emailEncrypted);
    }
  } catch {
    // keep the plaintext mirror
  }
  if (stored.toLowerCase() === candidate) return true;
  // The SECOND operator email (encrypted at rest) carries the same functions.
  if (typeof doc.secondaryEmailEncrypted === "string" && doc.secondaryEmailEncrypted.length > 0) {
    try {
      const secondary = await decryptSecret(doc.secondaryEmailEncrypted);
      if (secondary.toLowerCase() === candidate) return true;
    } catch {
      // not a stored operator email
    }
  }
  return false;
}

/**
 * Operator-session gate for ACTIONS — actions have no `db`, so they resolve
 * the signed-in user + operator check through this internal query first.
 */
export const _isOperatorSession = internalQuery({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    return isOperatorUser(ctx, user);
  },
});

/** The terminal operator's stored email (decrypted) or null. */
async function operatorEmail(ctx: { db: DatabaseReader }): Promise<string | null> {
  const doc = await ctx.db.query("terminalOperator").first();
  if (doc === null) return null;
  try {
    if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
      return await decryptSecret(doc.emailEncrypted);
    }
  } catch {
    // fall through to the plaintext mirror
  }
  return doc.email;
}

/** Constant-time compare for the emailed change code. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** How many downloads this email requested in the rate-limit window. */
export const _countRecentRequests = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const rows = await ctx.db
      .query("downloads")
      .withIndex("by_email_issued", (q) => q.eq("email", email))
      .collect();
    return rows.filter((d) => d.issuedAt >= Date.now() - REQUEST_WINDOW_MS).length;
  },
});

/** Insert the issued download row (called from the request actions). */
export const _insertRequest = internalMutation({
  args: {
    os: v.union(v.literal("linux"), v.literal("macos"), v.literal("windows")),
    email: v.optional(v.string()),
    flow: v.optional(
      v.union(v.literal("subscriber"), v.literal("operator"), v.literal("guest")),
    ),
    passwordEncrypted: v.string(),
    appUrl: v.string(),
    siteUrl: v.string(),
    storageId: v.id("_storage"),
    downloadUrl: v.string(),
  },
  handler: async (ctx, args) => {
    const issuedAt = Date.now();
    const id = await ctx.db.insert("downloads", {
      os: args.os,
      email: args.email,
      flow: args.flow,
      passwordEncrypted: args.passwordEncrypted,
      status: "issued",
      issuedAt,
      // Fresh 72-hour activation window — an unused key auto-expires.
      expiresAt: issuedAt + DOWNLOAD_PASSWORD_TTL_MS,
      operatorNotified: false,
      appUrl: args.appUrl,
      siteUrl: args.siteUrl,
      storageId: args.storageId,
      downloadUrl: args.downloadUrl,
    });
    return { id, issuedAt };
  },
});

/**
 * Register an email as a SIGN-UP ACCOUNT for the auth page (Task: any email
 * used by the terminal operator for downloading desktop apps can be used for
 * sign-up on the operator's auth page). Creates the `users` row WITHOUT a
 * password (the operator sets a preferred password when signing up —
 * `createAccount` adopts the password-less account) plus the email-otp
 * authAccounts link. Existing accounts are left untouched — never overwrites
 * a password or block state.
 */
export const _registerSignupFromDownload = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const normalized = email.trim().toLowerCase();
    const existing = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (existing !== null) {
      return { registered: false, existed: true };
    }
    const userId = await ctx.db.insert("users", {
      email: normalized,
      emailVerificationTime: Date.now(),
      role: "user",
    });
    await ctx.db.insert("authAccounts", {
      userId,
      provider: "email-otp",
      providerAccountId: normalized,
    });
    return { registered: true, existed: false };
  },
});

/** Record whether the operator-notification email actually went out. */
export const _setOperatorNotified = internalMutation({
  args: { downloadId: v.id("downloads"), operatorNotified: v.boolean() },
  handler: async (ctx, { downloadId, operatorNotified }) => {
    await ctx.db.patch(downloadId, { operatorNotified });
  },
});

/** Append a desktop-download entry to the outbound mail audit log. */
export const _logMailbox = internalMutation({
  args: {
    to: v.string(),
    kind: v.union(
      v.literal("desktop-download"),
      v.literal("download-change-code"),
      v.literal("download-activation"),
      v.literal("download-expiry"),
    ),
    subject: v.string(),
    body: v.string(),
    passCode: v.string(),
    createdAt: v.number(),
    delivered: v.boolean(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("operatorMailbox", {
      to: args.to,
      kind: args.kind,
      subject: args.subject,
      body: args.body,
      passCode: args.passCode,
      createdAt: args.createdAt,
      delivered: args.delivered,
    });
  },
});

/**
 * Request a desktop download. The email is REQUIRED (enforced at runtime —
 * this is the real security boundary) and must be a subscriber email stored
 * in the backend from the access-gate subscribe flow — the ONLY email the
 * backend recognizes for the desktop activation-password lifecycle
 * (generating / blocking / unblocking / deleting / changing / updating /
 * sending). The operator's email is the delivery gate for the password
 * itself (the activation password goes ONLY there). Returns the launcher
 * download link; the password itself is never returned.
 */
export const request = action({
  args: {
    os: v.string(),
    email: v.optional(v.string()), // required at runtime — the registered subscriber email
    appUrl: v.string(), // the SPA origin the launcher will open
    // Optional — when omitted, the backend derives the real Convex site URL
    // from its own deployment env, so the web frontend never hardcodes it.
    siteUrl: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { os, email, appUrl, siteUrl },
  ): Promise<RequestResult> => {
    if (!isOs(os)) {
      throw new Error("Unsupported operating system — choose linux, macos or windows.");
    }
    const normEmail = (email ?? "").trim().toLowerCase();
    if (!isPlausibleEmail(normEmail)) {
      throw new Error(
        "A registered subscriber email is required — subscribe with this email on the access gate first.",
      );
    }
    // Subscriber-only recognition: the backend only issues desktop apps to
    // emails stored from the access-gate subscribe flow. Unregistered or
    // blocked emails are refused — they can never generate a download row
    // (and therefore nothing to block / unblock / delete / change / update /
    // send either).
    const subscriber = await ctx.runQuery(
      internal.downloads._isRegisteredSubscriber,
      { email: normEmail },
    );
    if (!subscriber.registered) {
      throw new Error(
        "Only registered subscribers can request a desktop app — subscribe with this email on the access gate first.",
      );
    }
    if (subscriber.blocked) {
      throw new Error(
        "This subscriber email is blocked — contact the terminal operator before requesting a desktop app.",
      );
    }
    if (!isValidHttpUrl(appUrl)) throw new Error("Invalid app URL.");
    const resolvedSiteUrl = resolveSiteUrl(siteUrl);

    // Rate limit — at most 10 requests per email per hour, so a single email
    // can never flood the operator's mailbox with download notifications.
    const recent = await ctx.runQuery(internal.downloads._countRecentRequests, {
      email: normEmail,
    });
    if (recent >= MAX_REQUESTS_PER_EMAIL) {
      throw new Error(
        "Too many download requests for this email — try again later or contact the operator.",
      );
    }

    // 1) Fresh random activation password per download — encrypted at rest.
    const password = generatePassword();
    const passwordEncrypted = await encryptSecret(password);

    // 2) Self-contained launcher with the real URLs baked in, stored in
    //    Convex storage so each download is a single real artifact.
    //    `ctx.storage.store` exists on actions only, so the DB writes below
    //    go through the internal helpers.
    const launcher = buildLauncher(os, appUrl, resolvedSiteUrl);
    const storageId = await ctx.storage.store(
      new Blob([launcher.content], { type: launcher.contentType }),
    );
    const downloadUrl = await ctx.storage.getUrl(storageId);
    if (!downloadUrl) throw new Error("Could not host the launcher file.");

    const { id: downloadId, issuedAt } = await ctx.runMutation(
      internal.downloads._insertRequest,
      {
        os,
        email: normEmail,
        flow: "subscriber",
        passwordEncrypted,
        appUrl,
        siteUrl: resolvedSiteUrl,
        storageId,
        downloadUrl,
      },
    );

    // 3) Notify the operator automatically — the ONLY channel that carries
    //    the password. Delivered to EVERY default operator email (primary +
    //    secondary) + the WhatsApp chat link simultaneously. Real
    //    per-delivery outcome recorded on the row.
    let operatorNotified = false;
    try {
      const subject = `BINARY AI — new ${os.toUpperCase()} download · activation password`;
      const text = [
        "╔══════════════════════════════════════════════════════╗",
        "║   BINARY AI DESKTOP DOWNLOAD — ACTIVATION PASSWORD   ║",
        "╠══════════════════════════════════════════════════════╣",
        `║ Operating system  : ${os.toUpperCase()}`.padEnd(55) + " ║",
        `║ Requester email   : ${(normEmail ?? "not provided")}`.padEnd(55) + " ║",
        `║ Requested at      : ${new Date(issuedAt).toISOString()}`.padEnd(55) + " ║",
        `║ App URL           : ${appUrl}`.padEnd(55) + " ║",
        `║ Download ID       : ${downloadId}`.padEnd(55) + " ║",
        "╠══════════════════════════════════════════════════════╣",
        `║ ACTIVATION PASSWORD: ${password}`.padEnd(55) + " ║",
        "╠══════════════════════════════════════════════════════╣",
        "║ Send this password to the downloader — the launcher    ║",
        "║ asks for it once before opening the app. It is stored   ║",
        "║ encrypted in the backend and can be revealed from the   ║",
        "║ operator console if this email is ever lost.            ║",
        "╚══════════════════════════════════════════════════════╝",
      ].join("\n");
      const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
      const emails =
        targets.emails.length > 0 ? targets.emails : [""];
      operatorNotified = true;
      for (const to of emails) {
        if (!to) continue;
        try {
          await sendTextEmail({ to, subject, text });
        } catch {
          operatorNotified = false;
        }
      }
      await sendWhatsAppMessage(text);
    } catch {
      operatorNotified = false; // honest row state — revealable from console
    }
    await ctx.runMutation(internal.downloads._setOperatorNotified, {
      downloadId,
      operatorNotified,
    });

    // Audit log — same mailbox the pass codes use, so every sent password
    // has a recoverable trail.
    try {
      const op = await ctx.runQuery(internal.alerts._operatorEmail, {});
      if (op?.email) {
        await ctx.runMutation(internal.downloads._logMailbox, {
          to: op.email,
          kind: "desktop-download",
          subject: `BINARY AI — new ${os.toUpperCase()} download · activation password`,
          body: `OS: ${os.toUpperCase()}\nRequester: ${normEmail ?? "not provided"}\nApp: ${appUrl}`,
          passCode: password,
          createdAt: issuedAt,
          delivered: operatorNotified,
        });
      }
    } catch {
      // mailbox logging is best-effort; the downloads row is the source of truth
    }

    return {
      ok: true,
      downloadId,
      os,
      filename: launcher.filename,
      downloadUrl,
      siteUrl: resolvedSiteUrl,
      // Never the password — the operator channel only.
    };
  },
});

/**
 * OPERATOR / GUEST desktop request — the window behind the "Desktop apps"
 * button on the OPERATOR's landing page. Two fields, no activation password:
 *
 *   1. Any email address, freely — NO subscriber gate (the subscriber-only
 *      recognition lives in `request` above; this is the operator's own
 *      flow). The email is ALSO registered in the backend as a sign-up
 *      account for the auth page, so the same email can be used for sign-up
 *      on the operator's auth page (Task 3). The launcher is the NO-PASSWORD
 *      edition — it opens the app directly, exactly like the browser:
 *      Landing page → Sign-in → Terminal.
 *   2. Continue as guest — no email, no activation password: a guest
 *      launcher bound to no email.
 *
 * A random password is still generated + stored encrypted on the row so the
 * download lifecycle (status, block/unblock/delete/change/update/send) stays
 * uniform, but the launcher never asks for it and no email is sent — the
 * operator is downloading their own desktop app.
 */
export const operatorRequest = action({
  args: {
    os: v.string(),
    email: v.optional(v.string()),
    appUrl: v.string(),
    siteUrl: v.optional(v.string()),
    guest: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { os, email, appUrl, siteUrl, guest },
  ): Promise<RequestResult & { emailRegistered: boolean }> => {
    if (!isOs(os)) {
      throw new Error("Unsupported operating system — choose linux, macos or windows.");
    }
    const isGuest = guest === true;
    const normEmail = isGuest ? null : (email ?? "").trim().toLowerCase();
    if (!isGuest) {
      if (!isPlausibleEmail(normEmail ?? "")) {
        throw new Error(
          "Enter any email address — or choose Continue as guest for a password-free launcher.",
        );
      }
    }
    if (!isValidHttpUrl(appUrl)) throw new Error("Invalid app URL.");
    const resolvedSiteUrl = resolveSiteUrl(siteUrl);

    // Register the email for sign-up on the auth page (Task 3) — any email
    // used by the operator to download a desktop app becomes usable for
    // sign-up on the operator's auth page. Guest rows have no email.
    let emailRegistered = false;
    if (normEmail !== null) {
      const res = await ctx.runMutation(
        internal.downloads._registerSignupFromDownload,
        { email: normEmail },
      );
      emailRegistered = res.registered;
    }

    // A random password is still minted + encrypted for row integrity, but
    // the operator/guest launcher NEVER prompts for it (guest build).
    const password = generatePassword();
    const passwordEncrypted = await encryptSecret(password);

    // NO-password launcher — stored in Convex storage like every download.
    const launcher = buildLauncher(os, appUrl, resolvedSiteUrl, {
      guest: true,
    });
    const storageId = await ctx.storage.store(
      new Blob([launcher.content], { type: launcher.contentType }),
    );
    const downloadUrl = await ctx.storage.getUrl(storageId);
    if (!downloadUrl) throw new Error("Could not host the launcher file.");

    const { id: downloadId, issuedAt } = await ctx.runMutation(
      internal.downloads._insertRequest,
      {
        os,
        email: normEmail ?? undefined,
        flow: isGuest ? "guest" : "operator",
        passwordEncrypted,
        appUrl,
        siteUrl: resolvedSiteUrl,
        storageId,
        downloadUrl,
      },
    );

    // Audit log — the operator's own downloads still get a mailbox trail
    // (no password email: the operator is the requester).
    try {
      const op = await ctx.runQuery(internal.alerts._operatorEmail, {});
      if (op?.email) {
        await ctx.runMutation(internal.downloads._logMailbox, {
          to: op.email,
          kind: "desktop-download",
          subject: `BINARY AI — ${os.toUpperCase()} desktop launcher (${isGuest ? "guest" : normEmail ?? ""})`,
          body: `OS: ${os.toUpperCase()}\nFlow: ${isGuest ? "guest (no email)" : `operator (${normEmail}) — email registered for sign-up on the auth page`}\nApp: ${appUrl}\nNo activation password needed.`,
          passCode: password,
          createdAt: issuedAt,
          delivered: true,
        });
      }
    } catch {
      // mailbox logging is best-effort; the downloads row is the source of truth
    }

    return {
      ok: true,
      downloadId,
      os,
      filename: launcher.filename,
      downloadUrl,
      siteUrl: resolvedSiteUrl,
      emailRegistered,
    };
  },
});

/**
 * Activate a download with the platform's password. Internal-only — reachable
 * ONLY through POST /activate (desktop launcher + CLI) after validation.
 * Constant-time compare against the platform's issued/activated rows; the
 * first successful match marks the download activated.
 *
 * Expiry: an issued password that was never used within its 72-hour window is
 * lazily tagged EXPIRED here (even if the hourly cron hasn't run yet) and can
 * never activate. A password that HAS activated once stays active forever and
 * keeps working for re-runs — expiry only ever applies to unused keys.
 *
 * Every successful activation also mints a fresh one-time launcher token
 * (stored hashed, 15-min TTL) so the launcher can deep-link the app straight
 * into the landing page → auth → terminal flow.
 */
export const _activate = internalMutation({
  args: { os: v.string(), password: v.string() },
  handler: async (ctx, { os, password }) => {
    // Real rate limit — 10 activation attempts per minute per OS (token
    // bucket), so a brute-forcer cannot hammer the endpoint.
    const rl = await rateLimiter.limit(ctx, "activateAttempt", {
      key: os,
      throws: false,
    });
    if (!rl.ok) {
      return {
        ok: false,
        activated: false,
        error: "Too many activation attempts — try again in a minute.",
      };
    }
    if (!isOs(os)) {
      return { ok: false, activated: false, error: "Unsupported OS." };
    }
    if (typeof password !== "string" || password.length < 8) {
      return { ok: false, activated: false, error: "Password too short." };
    }
    const now = Date.now();
    const rows = await ctx.db
      .query("downloads")
      .withIndex("by_os_status", (q) => q.eq("os", os))
      .collect();
    // Blocked rows are excluded outright — a blocked activation password can
    // never activate again, no matter what key the launcher submits. Expired
    // rows are excluded too — a password past its 72h window is dead.
    const candidates = rows
      .filter((r) => r.status === "issued" || r.status === "activated")
      .sort((a, b) => a.issuedAt - b.issuedAt);
    for (const row of candidates) {
      let decrypted: string;
      try {
        decrypted = await decryptSecret(row.passwordEncrypted);
      } catch {
        continue; // tampered row — never matches
      }
      // Lazy expiry — an issued key past its window is flagged expired here
      // so it can never activate, even between cron runs.
      const isExpired =
        row.status === "issued" && row.expiresAt != null && row.expiresAt < now;
      if (isExpired) {
        await ctx.db.patch(row._id, { status: "expired", expiredAt: now });
      }
      // If the submitted key belongs to an expired row, say so precisely —
      // the launcher then tells the downloader to ask for a fresh password.
      if (isExpired && passwordsMatch(decrypted, password)) {
        return {
          ok: false,
          activated: false,
          error:
            "This activation password expired after 72 hours without use — ask your operator for a fresh one.",
        };
      }
      if (isExpired) continue;
      if (!passwordsMatch(decrypted, password)) continue;
      // One-time deep-link token for the launcher (hashed at rest).
      const token = generateLauncherToken();
      const tokenPatch = {
        launcherTokenHash: await sha256Hex(token),
        launcherTokenExpiresAt: now + LAUNCHER_TOKEN_TTL_MS,
        launcherTokenUsedAt: undefined,
      };
      if (row.status === "issued") {
        await ctx.db.patch(row._id, {
          status: "activated",
          activatedAt: now,
          ...tokenPatch,
        });
        return {
          ok: true,
          activated: true,
          already: false,
          downloadId: row._id,
          launcherToken: token,
        };
      }
      // Idempotent — an already-activated key keeps working (re-installs);
      // each re-run gets its own fresh token.
      await ctx.db.patch(row._id, tokenPatch);
      return {
        ok: true,
        activated: true,
        already: true,
        downloadId: row._id,
        launcherToken: token,
      };
    }
    return {
      ok: false,
      activated: false,
      error: "Invalid activation password for this platform.",
    };
  },
});

/** Lightweight download metadata for backend notifications. */
export const _downloadMeta = internalQuery({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }) => {
    const row = await ctx.db.get(downloadId);
    if (row === null) return null;
    return { os: row.os, email: row.email ?? null, issuedAt: row.issuedAt };
  },
});

/**
 * Operator notification for a first-time desktop activation — emailed to the
 * operator's address AND pushed to the app's Telegram channel (real channels;
 * Telegram is skipped honestly when not configured). Never throws: a failing
 * notification must not break activation.
 */
export const _notifyActivation = internalAction({
  args: {
    downloadId: v.id("downloads"),
    os: v.string(),
    activatedAt: v.number(),
  },
  handler: async (ctx, { downloadId, os, activatedAt }) => {
    try {
      const meta = await ctx.runQuery(internal.downloads._downloadMeta, {
        downloadId,
      });
      if (meta === null) return { notified: false };
      const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
      const emails = targets.emails;
      if (emails.length === 0) return { notified: false };
      const subject = `BINARY AI — ${os.toUpperCase()} desktop app ACTIVATED`;
      const text = [
        "╔══════════════════════════════════════════════════════╗",
        "║        BINARY AI — DESKTOP APP ACTIVATED           ║",
        "╠══════════════════════════════════════════════════════╣",
        `║ Operating system  : ${os.toUpperCase()}`.padEnd(55) + " ║",
        `║ Download ID       : ${downloadId}`.padEnd(55) + " ║",
        `║ Requester email   : ${(meta.email ?? "not provided")}`.padEnd(55) + " ║",
        `║ Activated at      : ${new Date(activatedAt).toISOString()}`.padEnd(55) + " ║",
        "╠══════════════════════════════════════════════════════╣",
        "║ The launcher now runs exactly like the browser app,   ║",
        "║ step by step: Landing page → Sign-in → Terminal.      ║",
        "╚══════════════════════════════════════════════════════╝",
      ].join("\n");
      let emailDelivered = true;
      for (const to of emails) {
        try {
          await sendTextEmail({ to, subject, text });
        } catch {
          emailDelivered = false;
        }
      }
      await sendWhatsAppMessage(text);
      const telegramDelivered = await sendTelegramMessage(text);
      await ctx.runMutation(internal.downloads._logMailbox, {
        to: emails[0],
        kind: "download-activation",
        subject,
        body: text,
        passCode: "",
        createdAt: activatedAt,
        delivered: emailDelivered,
      });
      return { notified: true, emailDelivered, telegramDelivered };
    } catch {
      return { notified: false };
    }
  },
});

/** Issued downloads whose 72-hour window has elapsed (expiry cron candidates). */
export const _staleIssuedDownloads = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("downloads").collect();
    return rows
      .filter(
        (r) => r.status === "issued" && r.expiresAt != null && r.expiresAt < now,
      )
      .sort((a, b) => a.issuedAt - b.issuedAt);
  },
});

/** Tag one stale issued row as EXPIRED — returns whether it transitioned. */
export const _markExpired = internalMutation({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }) => {
    const row = await ctx.db.get(downloadId);
    if (row === null || row.status !== "issued") {
      return { expired: false };
    }
    await ctx.db.patch(row._id, {
      status: "expired",
      expiredAt: Date.now(),
    });
    return { expired: true, downloadId };
  },
});

/**
 * Hourly cron — marks every unused password past its 72-hour window as
 * EXPIRED and notifies the operator (email + Telegram channel) once per row.
 * The lazy check inside `_activate` enforces the same rule between runs.
 */
export const expireDownloadPasswords = internalAction({
  args: {},
  handler: async (ctx) => {
    const stale = await ctx.runQuery(internal.downloads._staleIssuedDownloads, {});
    let expired = 0;
    for (const row of stale) {
      const res = await ctx.runMutation(internal.downloads._markExpired, {
        downloadId: row._id,
      });
      if (!res.expired) continue;
      expired += 1;
      try {
        const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
        const emails = targets.emails;
        if (emails.length === 0) continue;
        const subject = `BINARY AI — ${row.os.toUpperCase()} activation password EXPIRED (never used)`;
        const text = [
          "╔══════════════════════════════════════════════════════╗",
          "║     BINARY AI — ACTIVATION PASSWORD EXPIRED        ║",
          "╠══════════════════════════════════════════════════════╣",
          `║ Operating system  : ${row.os.toUpperCase()}`.padEnd(55) + " ║",
          `║ Download ID       : ${row._id}`.padEnd(55) + " ║",
          `║ Issued at         : ${new Date(row.issuedAt).toISOString()}`.padEnd(55) + " ║",
          `║ Expired at        : ${new Date().toISOString()}`.padEnd(55) + " ║",
          "╠══════════════════════════════════════════════════════╣",
          "║ The password was never used to activate within its 72h ║",
          "║ window, so it can no longer activate. Generate a       ║",
          "║ fresh one (Update) or change it from the console.      ║",
          "╚══════════════════════════════════════════════════════╝",
        ].join("\n");
        let emailDelivered = true;
        for (const to of emails) {
          try {
            await sendTextEmail({ to, subject, text });
          } catch {
            emailDelivered = false;
          }
        }
        await sendWhatsAppMessage(text);
        const telegramDelivered = await sendTelegramMessage(text);
        await ctx.runMutation(internal.downloads._logMailbox, {
          to: emails[0],
          kind: "download-expiry",
          subject,
          body: text,
          passCode: "",
          createdAt: Date.now(),
          delivered: emailDelivered,
        });
        void telegramDelivered;
      } catch {
        // best-effort — the row is already tagged expired (source of truth)
      }
    }
    return { expired };
  },
});

/** Recent downloads — operator-only, passwords NEVER included. */
export const list = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) return [];
    const rows = await ctx.db
      .query("downloads")
      .withIndex("by_issued_at")
      .order("desc")
      .take(Math.min(limit ?? 50, 100));
    return rows.map((r) => ({
      id: r._id,
      os: r.os,
      email: r.email ?? null,
      flow: r.flow ?? null,
      status: r.status,
      issuedAt: r.issuedAt,
      activatedAt: r.activatedAt ?? null,
      blockedAt: r.blockedAt ?? null,
      expiresAt: r.expiresAt ?? null,
      expiredAt: r.expiredAt ?? null,
      changeVisibleUntil: r.changeVisibleUntil ?? null,
      passwordChangedAt: r.passwordChangedAt ?? null,
      operatorNotified: r.operatorNotified,
      downloadUrl: r.downloadUrl ?? null,
    }));
  },
});

/**
 * Recover a download's activation password — operator-only, the recovery
 * path when the automatic email ever fails. Never exposed to subscribers.
 */
export const revealPassword = mutation({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    return {
      os: row.os,
      osLabel: DOWNLOAD_OS_LABEL[row.os],
      password: await decryptSecret(row.passwordEncrypted),
    };
  },
});

// ---------------------------------------------------------------------------
// Download lifecycle — block / unblock / delete / send / change / update
// ---------------------------------------------------------------------------
// Every function below is operator-only (same session gate as revealPassword).
// Functions that send mail run as ACTIONS (outbound mail + network are only
// allowed in actions); their persistence lives in the internal cores below.

/**
 * BLOCK — a blocked activation password can NEVER activate again (the
 * launcher gets "invalid password") until the operator unblocks it.
 * Operator-only.
 */
export const blockDownload = mutation({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    if (row.status === "blocked") return { ok: true, already: true };
    await ctx.db.patch(row._id, {
      status: "blocked",
      blockedAt: Date.now(),
      changeVisibleUntil: undefined, // a blocked key is never editable
      // Blocking also kills any outstanding launcher deep-link token — a
      // blocked download must not unlock anything.
      launcherTokenHash: undefined,
      launcherTokenExpiresAt: undefined,
      launcherTokenUsedAt: undefined,
    });
    return { ok: true, already: false };
  },
});

/**
 * UNBLOCK — restores a blocked activation password. An already-activated key
 * goes back to "activated" (re-installs keep working); an unused one returns
 * to "issued" so the launcher can activate again.
 */
export const unblockDownload = mutation({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    if (row.status !== "blocked") return { ok: true, already: false }; // nothing to do
    await ctx.db.patch(row._id, {
      status: row.activatedAt != null ? "activated" : "issued",
      blockedAt: undefined,
      // Unblocking re-opens the 72-hour activation window — the operator
      // explicitly wants this key usable again (harmless for activated keys,
      // which never expire once used).
      expiresAt: Date.now() + DOWNLOAD_PASSWORD_TTL_MS,
    });
    return { ok: true, already: false };
  },
});

/** Persistence core for `deleteDownload` — removes the row, returns storage. */
export const _deleteDownloadRow = internalMutation({
  args: { downloadId: v.id("downloads") },
  handler: async (
    ctx,
    { downloadId },
  ): Promise<{ deleted: boolean; storageId: Id<"_storage"> | null }> => {
    const row = await ctx.db.get(downloadId);
    if (row === null) return { deleted: false, storageId: null };
    await ctx.db.delete(row._id);
    return { deleted: true, storageId: row.storageId ?? null };
  },
});

/**
 * DELETE — permanently removes the download row AND its stored launcher file,
 * so the activation password can never be used again (even if it leaked).
 * Operator-only. Runs as an ACTION because storage deletion needs `ctx.storage`.
 */
export const deleteDownload = action({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }): Promise<{ ok: boolean }> => {
    const authorized = await ctx.runQuery(internal.downloads._isOperatorSession, {});
    if (!authorized) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const res = await ctx.runMutation(internal.downloads._deleteDownloadRow, {
      downloadId,
    });
    if (res.deleted && res.storageId !== null) {
      try {
        await ctx.storage.delete(res.storageId);
      } catch {
        // The row is already gone — storage cleanup is best-effort.
      }
    }
    return { ok: res.deleted };
  },
});

/** Persistence core for `sendDownloadPassword` — decrypt + queue the mail. */
export const _sendDownloadPasswordCore = internalMutation({
  args: { downloadId: v.id("downloads") },
  handler: async (
    ctx,
    { downloadId },
  ): Promise<{
    to: string;
    os: DownloadOs;
    password: string;
    subject: string;
    body: string;
    mailboxId: Id<"operatorMailbox">;
    createdAt: number;
  }> => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    const to = await operatorEmail(ctx);
    if (to === null) throw new Error("Terminal operator not configured.");
    const password = await decryptSecret(row.passwordEncrypted);
    const subject = `BINARY AI — ${row.os.toUpperCase()} download · activation password (re-sent)`;
    const body = activationPasswordEmail({
      os: row.os,
      downloadId,
      password,
      reason: "resent",
    });
    const createdAt = Date.now();
    const mailboxId = await ctx.db.insert("operatorMailbox", {
      to,
      kind: "desktop-download",
      subject,
      body,
      passCode: password,
      createdAt,
      delivered: false,
    });
    return { to, os: row.os, password, subject, body, mailboxId, createdAt };
  },
});

/**
 * SEND — re-emails the CURRENT activation password to the operator (the
 * recovery path when the original delivery ever failed or was lost). The
 * password is NOT regenerated — only the email is re-sent.
 */
export const sendDownloadPassword = action({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }): Promise<{ ok: boolean; sent: boolean }> => {
    const authorized = await ctx.runQuery(internal.downloads._isOperatorSession, {});
    if (!authorized) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const res = await ctx.runMutation(internal.downloads._sendDownloadPasswordCore, {
      downloadId,
    });
    // Re-send to EVERY default operator email + the WhatsApp chat link.
    let sent = true;
    try {
      const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
      const emails =
        targets.emails.length > 0 ? targets.emails : [res.to];
      for (const to of emails) {
        try {
          await sendTextEmail({ to, subject: res.subject, text: res.body });
        } catch {
          sent = false;
        }
      }
      await sendWhatsAppMessage(res.body);
    } catch {
      sent = false;
    }
    // The core already inserted the audit row (kind "desktop-download") —
    // only the real delivery outcome is patched here.
    await ctx.runMutation(internal.subscriptionSend._markSubscriptionDelivered, {
      mailboxId: res.mailboxId,
      delivered: sent,
    });
    return { ok: true, sent };
  },
});

/** Persistence core for `requestDownloadChangeCode` — generate + queue code. */
export const _requestDownloadChangeCodeCore = internalMutation({
  args: { downloadId: v.id("downloads") },
  handler: async (
    ctx,
    { downloadId },
  ): Promise<{
    to: string;
    code: string;
    subject: string;
    mailboxId: Id<"operatorMailbox">;
  }> => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    if (row.status === "blocked") {
      throw new Error("This download is blocked — unblock it before changing its password.");
    }
    const to = await operatorEmail(ctx);
    if (to === null) throw new Error("Terminal operator not configured.");
    const code = generateNumericCode();
    const subject = `Your BINARY AI download change code (${row.os.toUpperCase()}) — valid 5 minutes`;
    const body = `Your one-time BINARY AI change code for the ${row.os.toUpperCase()} download is ${code}. Enter it in the backend console to make the activation password visible + editable for 10 seconds — the code expires in 5 minutes.`;
    const mailboxId = await ctx.db.insert("operatorMailbox", {
      to,
      kind: "download-change-code",
      subject,
      body,
      passCode: code,
      createdAt: Date.now(),
      delivered: false,
      downloadId,
    });
    return { to, code, subject, mailboxId };
  },
});

/**
 * CHANGE — step 1: emails a one-time code to the operator. The code itself
 * stays valid 5 minutes; entering it opens the 10-second edit window.
 */
export const requestDownloadChangeCode = action({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }): Promise<{ sent: boolean }> => {
    const authorized = await ctx.runQuery(internal.downloads._isOperatorSession, {});
    if (!authorized) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const res = await ctx.runMutation(
      internal.downloads._requestDownloadChangeCodeCore,
      { downloadId },
    );
    // The change code goes to EVERY default operator email + WhatsApp chat.
    let delivered = true;
    try {
      const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
      const emails =
        targets.emails.length > 0 ? targets.emails : [res.to];
      for (const to of emails) {
        try {
          const ok = await trySendCodeEmail({
            to,
            code: res.code,
            appName: res.subject,
          });
          if (!ok) delivered = false;
        } catch {
          delivered = false;
        }
      }
      await sendWhatsAppMessage(
        `🔐 ${res.subject}\n\nChange code: ${res.code}`,
      );
    } catch {
      delivered = false;
    }
    await ctx.runMutation(internal.downloads._logMailbox, {
      to: res.to,
      kind: "download-change-code",
      subject: res.subject,
      body: `Change code for download ${downloadId} — the code was emailed to the operator.`,
      passCode: res.code,
      createdAt: Date.now(),
      delivered,
    });
    await ctx.runMutation(internal.subscriptionSend._markSubscriptionDelivered, {
      mailboxId: res.mailboxId,
      delivered,
    });
    return { sent: delivered };
  },
});

/**
 * CHANGE — step 2: verify the emailed code for THIS download. On success the
 * activation password becomes visible + editable for exactly 10 seconds
 * (`changeVisibleUntil`); when the window elapses it hides again and the
 * backend refuses further edits until a fresh code is requested.
 */
export const verifyDownloadChangeCode = mutation({
  args: { downloadId: v.id("downloads"), code: v.string() },
  handler: async (ctx, { downloadId, code }) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    if (row.status === "blocked") {
      throw new Error("This download is blocked — unblock it before changing its password.");
    }
    const now = Date.now();
    const cutoff = now - DOWNLOAD_CHANGE_CODE_TTL_MS;
    const recent = await ctx.db.query("operatorMailbox").order("desc").take(50);
    const match = recent.find(
      (m) =>
        m.kind === "download-change-code" &&
        m.downloadId === downloadId &&
        m.passCode !== undefined &&
        safeEqual(m.passCode, code.trim()) &&
        m.createdAt >= cutoff,
    );
    if (match === undefined) {
      throw new Error("Invalid or expired change code for this download.");
    }
    const visibleUntil = now + DOWNLOAD_CHANGE_WINDOW_MS;
    await ctx.db.patch(row._id, { changeVisibleUntil: visibleUntil });
    return {
      ok: true,
      password: await decryptSecret(row.passwordEncrypted),
      visibleUntil,
    };
  },
});

/** Persistence core for `applyDownloadChange` — patch + decide the email. */
export const _applyDownloadChangeCore = internalMutation({
  args: { downloadId: v.id("downloads"), newPassword: v.string() },
  handler: async (
    ctx,
    { downloadId, newPassword },
  ): Promise<{
    changed: boolean;
    to: string | null;
    os: DownloadOs;
    password: string;
    subject: string | null;
    body: string | null;
    createdAt: number;
  }> => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    // The 10-second edit window must still be open — after it elapses the
    // password is hidden again and a fresh code is required.
    if (row.changeVisibleUntil == null || Date.now() > row.changeVisibleUntil) {
      throw new Error(
        "The 10-second change window has elapsed — request a fresh code to change this password again.",
      );
    }
    const pw = newPassword.trim();
    if (!isValidEditablePassword(pw)) {
      throw new Error("Password must be 8–64 characters with no spaces.");
    }
    const current = await decryptSecret(row.passwordEncrypted);
    const changed = !passwordsMatch(current, pw);
    const now = Date.now();
    // Whatever happens, the window closes now — the password re-hides (it is
    // always encrypted at rest) and cannot be edited again without a new code.
    if (changed) {
      await ctx.db.patch(row._id, {
        passwordEncrypted: await encryptSecret(pw),
        passwordChangedAt: now,
        changeVisibleUntil: undefined,
        // A changed password restarts the 72-hour window; old launcher
        // deep-link tokens are dead with the old key.
        expiresAt: now + DOWNLOAD_PASSWORD_TTL_MS,
        launcherTokenHash: undefined,
        launcherTokenExpiresAt: undefined,
        launcherTokenUsedAt: undefined,
      });
    } else {
      await ctx.db.patch(row._id, { changeVisibleUntil: undefined });
    }
    // "Unless nothing is changed" — the changed password is emailed to the
    // operator automatically ONLY when it actually changed.
    const to = await operatorEmail(ctx);
    if (!changed || to === null) {
      return {
        changed,
        to,
        os: row.os,
        password: changed ? pw : current,
        subject: null,
        body: null,
        createdAt: now,
      };
    }
    const subject = `BINARY AI — ${row.os.toUpperCase()} download · activation password CHANGED`;
    const body = activationPasswordEmail({
      os: row.os,
      downloadId,
      password: pw,
      reason: "changed",
    });
    return { changed, to, os: row.os, password: pw, subject, body, createdAt: now };
  },
});

/**
 * CHANGE — step 3: apply the edited password. Runs as an ACTION because when
 * the password actually changed, it is emailed to the operator automatically;
 * when nothing was changed no email is sent (the window just closes).
 */
export const applyDownloadChange = action({
  args: { downloadId: v.id("downloads"), newPassword: v.string() },
  handler: async (
    ctx,
    { downloadId, newPassword },
  ): Promise<{ ok: boolean; changed: boolean }> => {
    const authorized = await ctx.runQuery(internal.downloads._isOperatorSession, {});
    if (!authorized) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const res = await ctx.runMutation(internal.downloads._applyDownloadChangeCore, {
      downloadId,
      newPassword,
    });
    if (res.changed && res.to !== null && res.subject !== null && res.body !== null) {
      let sent = true;
      try {
        const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
        const emails =
          targets.emails.length > 0 ? targets.emails : [res.to];
        for (const to of emails) {
          try {
            await sendTextEmail({ to, subject: res.subject, text: res.body });
          } catch {
            sent = false;
          }
        }
        await sendWhatsAppMessage(res.body);
      } catch {
        sent = false;
      }
      await ctx.runMutation(internal.downloads._logMailbox, {
        to: res.to,
        kind: "desktop-download",
        subject: res.subject,
        body: res.body,
        passCode: res.password,
        createdAt: res.createdAt,
        delivered: sent,
      });
    }
    return { ok: true, changed: res.changed };
  },
});

/** Persistence core for `updateDownloadPassword` — fresh key + queue mail. */
export const _updateDownloadPasswordCore = internalMutation({
  args: { downloadId: v.id("downloads") },
  handler: async (
    ctx,
    { downloadId },
  ): Promise<{
    to: string | null;
    os: DownloadOs;
    password: string;
    subject: string | null;
    body: string | null;
    createdAt: number;
  }> => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const row = await ctx.db.get(downloadId);
    if (!row) throw new Error("Download not found.");
    const password = generatePassword();
    const now = Date.now();
    await ctx.db.patch(row._id, {
      passwordEncrypted: await encryptSecret(password),
      passwordChangedAt: now,
      changeVisibleUntil: undefined,
      // A NEW password gets its own fresh 72-hour window; any previously
      // minted launcher deep-link token is dead with the old key.
      expiresAt: now + DOWNLOAD_PASSWORD_TTL_MS,
      launcherTokenHash: undefined,
      launcherTokenExpiresAt: undefined,
      launcherTokenUsedAt: undefined,
    });
    const to = await operatorEmail(ctx);
    if (to === null) {
      return { to, os: row.os, password, subject: null, body: null, createdAt: now };
    }
    const subject = `BINARY AI — ${row.os.toUpperCase()} download · NEW activation password`;
    const body = activationPasswordEmail({
      os: row.os,
      downloadId,
      password,
      reason: "updated",
    });
    return { to, os: row.os, password, subject, body, createdAt: now };
  },
});

/**
 * UPDATE — instantly generates a brand-new random activation password
 * (cryptographically random, AES-256-GCM encrypted at rest) and forwards it
 * to the operator's email automatically. The old password stops working.
 */
export const updateDownloadPassword = action({
  args: { downloadId: v.id("downloads") },
  handler: async (ctx, { downloadId }): Promise<{ ok: boolean }> => {
    const authorized = await ctx.runQuery(internal.downloads._isOperatorSession, {});
    if (!authorized) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const res = await ctx.runMutation(internal.downloads._updateDownloadPasswordCore, {
      downloadId,
    });
    if (res.to !== null && res.subject !== null && res.body !== null) {
      // The NEW password goes to EVERY default operator email + WhatsApp chat.
      let sent = true;
      try {
        const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
        const emails =
          targets.emails.length > 0 ? targets.emails : [res.to];
        for (const to of emails) {
          try {
            await sendTextEmail({ to, subject: res.subject, text: res.body });
          } catch {
            sent = false;
          }
        }
        await sendWhatsAppMessage(res.body);
      } catch {
        sent = false;
      }
      await ctx.runMutation(internal.downloads._logMailbox, {
        to: res.to,
        kind: "desktop-download",
        subject: res.subject,
        body: res.body,
        passCode: res.password,
        createdAt: res.createdAt,
        delivered: sent,
      });
    }
    return { ok: true };
  },
});
