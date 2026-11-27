import { v } from "convex/values";
import { internalQuery, mutation, query } from "../_generated/server";
import { rateLimiter } from "../rateLimiter";
import { getCurrentUser } from "../users";

/**
 * Preferred-password rules for email-OTP sign-ups:
 * at least 8 characters, one capital letter, one number, one special symbol.
 * Exported so the auth page and tests share the exact same rule set.
 */
export const PASSWORD_RULES = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

export const passwordMeetsRules = (password: string): boolean =>
  typeof password === "string" && PASSWORD_RULES.test(password);

const EMAIL_RULES = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();

const enc = new TextEncoder();
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? []);

/** Constant-time hex comparison — no early exit on a mismatching byte. */
function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * PBKDF2-SHA256 via the platform Web Crypto API (the same global `crypto`
 * the email-OTP provider already uses). 16-byte random salt, 210k iterations.
 * Exported so the operator console (signups.ts) can set a new preferred
 * password for a registered account with the exact same hashing.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 210_000, hash: "SHA-256" },
    keyMaterial,
    512,
  );
  return `pbkdf2-sha256$210000$${toHex(salt)}$${toHex(new Uint8Array(bits))}`;
}

/**
 * Verify a plaintext password against a stored `pbkdf2-sha256$…` hash.
 * Used by the `direct-email` auth provider's authorize hook so the login box
 * (email + password) is validated server-side against the registered account.
 * Returns false for any malformed hash or non-string input — never throws.
 */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  if (typeof password !== "string" || typeof stored !== "string") {
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number(parts[1]);
  const salt = fromHex(parts[2]);
  const expected = parts[3];
  if (!Number.isFinite(iterations) || salt.length === 0) return false;
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      keyMaterial,
      512,
    );
    return safeEqualHex(expected, toHex(new Uint8Array(bits)));
  } catch {
    return false;
  }
}

/**
 * Check whether an email is registered in the backend. This is the exact gate
 * the auth page uses before granting direct access to the terminal — only
 * registered emails resolve to a session. A BLOCKED sign-up email reports
 * false so the forgot-password OTP flow refuses it at the app level (blocked
 * accounts cannot recover or reset anything).
 */
export const isRegistered = query({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RULES.test(normalized)) return false;
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (user === null) return false;
    // Blocked by the terminal operator — treated as not registered.
    return user.accountBlocked !== true;
  },
});

/**
 * Internal lookup used by the `direct-email` auth provider's authorize hook:
 * resolves a registered email to its user id (or null). The authorize callback
 * runs inside the auth sign-in action, which has no direct `ctx.db` — so it
 * queries through this internal function.
 */
export const _getUserIdByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RULES.test(normalized)) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    return user !== null ? user._id : null;
  },
});

/**
 * Internal lookup returning the FULL registered user doc (including the
 * stored password hash) so the `direct-email` provider can verify the typed
 * password server-side before issuing a session.
 */
export const _getUserByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RULES.test(normalized)) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    return user;
  },
});

/**
 * Create a registered account from the sign-up form (preferred email +
 * preferred password). The email + PBKDF2 password hash are stored in the
 * backend so the email is "registered" — typing it in the login box then
 * grants direct access via the `direct-email` provider. An `authAccounts`
 * row (provider "email-otp") is created alongside so the forgot-password OTP
 * flow links to THIS user instead of minting a duplicate.
 *
 * ADOPTION (desktop-download sign-ups): the terminal operator can use ANY
 * email in the operator desktop-apps window, and that email is registered in
 * the backend for sign-up on the auth page (a `users` row with no password
 * yet). When the operator later signs up with that email here, the existing
 * password-less account is ADOPTED: the preferred password is set on it and
 * the email-otp account is linked, so the same email works for sign-in — no
 * duplicate row, no "already registered" dead end. Blocked accounts are
 * refused outright.
 */
export const createAccount = mutation({
  args: { email: v.string(), password: v.string() },
  handler: async (ctx, { email, password }) => {
    const normalized = normalizeEmail(email);
    if (!EMAIL_RULES.test(normalized)) {
      throw new Error("Enter a valid email address.");
    }
    // Real rate limit — at most 10 sign-ups per hour per email.
    const rl = await rateLimiter.limit(ctx, "accountCreate", {
      key: normalized,
      throws: true,
    });
    void rl;
    if (!passwordMeetsRules(password)) {
      throw new Error(
        "Password must be at least 8 characters and include one capital letter, one number and one special symbol.",
      );
    }
    const existing = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (existing !== null) {
      if (existing.accountBlocked === true) {
        throw new Error(
          "This email has been blocked by the terminal operator — contact support to restore access.",
        );
      }
      if (typeof existing.passwordHash === "string") {
        throw new Error(
          "This email is already registered. Sign in below instead.",
        );
      }
      // Adopt a password-less account registered earlier via a desktop
      // download (operator flow) — set the preferred password + link the
      // email-otp account so forgot-password resolves to this same user.
      await ctx.db.patch(existing._id, {
        passwordHash: await hashPassword(password),
        emailVerificationTime: existing.emailVerificationTime ?? Date.now(),
      });
      const linked = await ctx.db
        .query("authAccounts")
        .withIndex("userIdAndProvider", (q) =>
          q.eq("userId", existing._id).eq("provider", "email-otp"),
        )
        .first();
      if (linked === null) {
        await ctx.db.insert("authAccounts", {
          userId: existing._id,
          provider: "email-otp",
          providerAccountId: normalized,
        });
      }
      return { ok: true, adopted: true };
    }
    const userId = await ctx.db.insert("users", {
      email: normalized,
      emailVerificationTime: Date.now(),
      passwordHash: await hashPassword(password),
      role: "user",
    });
    // Link the email-otp account so the forgot-password OTP verification
    // resolves to the same user (no duplicate user rows).
    await ctx.db.insert("authAccounts", {
      userId,
      provider: "email-otp",
      providerAccountId: normalized,
    });
    return { ok: true, adopted: false };
  },
});

/**
 * Store the preferred password chosen at sign-up. Called right after the
 * email-OTP verification creates the account; the password is hashed
 * server-side and never stored or returned in plain text. Also used by the
 * forgot-password flow once the user proves email ownership via OTP.
 * Blocked accounts are refused — a blocked email cannot reset anything.
 */
export const setPassword = mutation({
  args: { password: v.string() },
  handler: async (ctx, { password }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    if (user.accountBlocked === true) {
      throw new Error(
        "This account has been blocked by the terminal operator — contact support to restore access.",
      );
    }
    if (!passwordMeetsRules(password)) {
      throw new Error(
        "Password must be at least 8 characters and include one capital letter, one number and one special symbol.",
      );
    }
    await ctx.db.patch(user._id, {
      passwordHash: await hashPassword(password),
    });
    return { ok: true };
  },
});
