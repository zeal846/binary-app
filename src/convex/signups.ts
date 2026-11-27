import { v } from "convex/values";
import { DatabaseReader, mutation, query } from "./_generated/server";
import { getCurrentUser } from "./users";
import { verifyOperatorCredentials } from "./operator";
import {
  PASSWORD_RULES,
  hashPassword,
  normalizeEmail,
} from "./auth/register";

/**
 * Sign-up email management — the registered accounts created on the auth
 * page (any email + preferred password, no pass codes) and the accounts the
 * terminal operator registers through the operator desktop-apps window (any
 * email used to download a desktop app becomes usable for sign-up on the
 * auth page). Every function here is OPERATOR-ONLY: the terminal operator's
 * email + passphrase are re-verified server-side on every read/write, exactly
 * like the subscriber registry.
 *
 * Per email address the operator console offers:
 *   - BLOCK   — `accountBlocked` on the user row. A blocked sign-up email can
 *               no longer sign in (the `direct-email` authorize hook refuses
 *               it) and the forgot-password OTP flow refuses it too.
 *   - UNBLOCK — clears the flag; sign-in works again.
 *   - DELETE  — permanently removes the user row + its auth accounts (+ any
 *               live auth sessions), so the email is free to sign up fresh.
 *   - CHANGE  — sets a NEW preferred password for the account (hashed with
 *               the exact same PBKDF2 rules the sign-up form uses).
 *   - UPDATE  — changes the EMAIL ADDRESS of the account: `users.email` and
 *               the linked email-otp `authAccounts.providerAccountId` are
 *               updated together, so the old address stops signing in and the
 *               new one resolves to the same account.
 *
 * Nothing here is mocked: every action mutates the real users/authAccounts
 * rows and is enforced by the real sign-in path.
 */

const EMAIL_RULES = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Operator-only guard — same as the subscriber registry. */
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
 * Operator console — every registered sign-up email with its block state.
 * Lists non-anonymous users (rows with an email). Requires the operator's
 * email + passphrase (verified server-side).
 */
export const listSignups = query({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const rows = await ctx.db.query("users").collect();
    const out: Array<{
      id: string;
      email: string;
      status: "active" | "blocked";
      hasPassword: boolean;
      registeredAt: number;
    }> = [];
    for (const user of rows) {
      if (typeof user.email !== "string" || user.email.length === 0) continue;
      out.push({
        id: user._id,
        email: user.email,
        status: user.accountBlocked === true ? "blocked" : "active",
        hasPassword: typeof user.passwordHash === "string",
        registeredAt:
          user.emailVerificationTime ?? user._creationTime ?? Date.now(),
      });
    }
    return out.sort((a, b) => a.registeredAt - b.registeredAt);
  },
});

/**
 * BLOCK / UNBLOCK a sign-up email. Blocked accounts can no longer sign in
 * (direct-email) and the forgot-password flow refuses them. Operator-only.
 */
export const setSignupStatus = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    status: v.union(v.literal("active"), v.literal("blocked")),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, email, status }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const normalized = normalizeEmail(email);
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (user === null) {
      throw new Error("No registered account for this email.");
    }
    await ctx.db.patch(user._id, {
      accountBlocked: status === "blocked" ? true : undefined,
    });
    return { ok: true, status };
  },
});

/**
 * DELETE a sign-up email — permanently removes the user row, its linked
 * email-otp auth account and any live auth sessions. The email is then free
 * to sign up fresh. Operator-only.
 */
export const deleteSignup = mutation({
  args: { operatorEmail: v.string(), operatorPassphrase: v.string(), email: v.string() },
  handler: async (ctx, { operatorEmail, operatorPassphrase, email }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const normalized = normalizeEmail(email);
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (user === null) {
      throw new Error("No registered account for this email.");
    }
    const accounts = await ctx.db
      .query("authAccounts")
      .withIndex("userIdAndProvider", (q) => q.eq("userId", user._id))
      .collect();
    for (const account of accounts) await ctx.db.delete(account._id);
    // Kill any live sessions so the deleted account cannot stay signed in.
    const sessions = await ctx.db
      .query("authSessions")
      .withIndex("userId", (q) => q.eq("userId", user._id))
      .collect();
    for (const session of sessions) await ctx.db.delete(session._id);
    await ctx.db.delete(user._id);
    return { ok: true };
  },
});

/**
 * CHANGE — the operator sets a NEW preferred password for a registered
 * sign-up email. The password must satisfy the same rules as the sign-up
 * form; it is hashed server-side (PBKDF2-SHA256) and never returned.
 * Operator-only.
 */
export const changeSignupPassword = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    newPassword: v.string(),
  },
  handler: async (
    ctx,
    { operatorEmail, operatorPassphrase, email, newPassword },
  ) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const normalized = normalizeEmail(email);
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalized))
      .first();
    if (user === null) {
      throw new Error("No registered account for this email.");
    }
    if (!PASSWORD_RULES.test(newPassword)) {
      throw new Error(
        "Password must be at least 8 characters and include one capital letter, one number and one special symbol.",
      );
    }
    await ctx.db.patch(user._id, {
      passwordHash: await hashPassword(newPassword),
      accountBlocked: undefined, // a freshly-changed credential clears a block
    });
    return { ok: true };
  },
});

/**
 * UPDATE — changes the EMAIL ADDRESS of a registered sign-up account. The
 * users.email and the linked email-otp authAccount.providerAccountId are
 * updated together, so the old address no longer signs in and the new one
 * resolves to the same account. Operator-only.
 */
export const updateSignupEmail = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    newEmail: v.string(),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, email, newEmail }) => {
    await requireOperator(ctx, operatorEmail, operatorPassphrase);
    const from = normalizeEmail(email);
    const to = normalizeEmail(newEmail);
    if (!EMAIL_RULES.test(to)) {
      throw new Error("Enter a valid new email address.");
    }
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", from))
      .first();
    if (user === null) {
      throw new Error("No registered account for this email.");
    }
    if (to !== from) {
      const clash = await ctx.db
        .query("users")
        .withIndex("email", (q) => q.eq("email", to))
        .first();
      if (clash !== null && clash._id !== user._id) {
        throw new Error("This email is already registered to another account.");
      }
    }
    await ctx.db.patch(user._id, { email: to });
    const accounts = await ctx.db
      .query("authAccounts")
      .withIndex("userIdAndProvider", (q) => q.eq("userId", user._id))
      .collect();
    for (const account of accounts) {
      if (account.providerAccountId === from) {
        await ctx.db.patch(account._id, { providerAccountId: to });
      }
    }
    return { ok: true };
  },
});
