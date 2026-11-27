import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { verifyOperatorCredentials } from "../operator";
import { normalizeEmail } from "../lib/passcodes";

/**
 * Dev-cleanup helper — removes a TEST subscriber and every trace it left in
 * the backend (subscriber row, mailbox entries, uploaded attachments, and the
 * auth account created for the same email), so automated journey tests never
 * pollute the real deployment.
 *
 * Operator-gated: the terminal operator's email + passphrase are re-verified
 * server-side before anything is touched — the same guard every other
 * subscriber-management function uses. This is NOT reachable anonymously.
 *
 * Matches the same conventions as the operator console's delete/block/
 * unblock flows, but is intentionally thorough: it also clears the Convex
 * storage attachments referenced by the mailbox rows and the sign-up account
 * (users + authAccounts + authSessions) so a purged email can be re-run
 * end-to-end from scratch. Pass `mailbox: false` to remove ONLY the sign-up
 * account — used for e2e-created operator accounts, where the operator's
 * real mailbox/audit history must be preserved.
 */
export const purgeTestSubscriber = mutation({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    email: v.string(),
    // When false, only the sign-up account (users/authAccounts/authSessions)
    // is removed — the mailbox/audit history is left untouched. Used when
    // cleaning up an e2e-created OPERATOR account, where the operator's real
    // mailbox rows must never be swept.
    mailbox: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { operatorEmail, operatorPassphrase, email, mailbox },
  ) => {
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

    const marker = normalizeEmail(email);
    const summary = {
      ok: true,
      subscriberDeleted: false,
      mailboxDeleted: 0,
      attachmentsPurged: 0,
      usersDeleted: 0,
      authAccountsDeleted: 0,
      authSessionsDeleted: 0,
    };

    // 1. Subscriber row (one per email).
    const subscriber = await ctx.db
      .query("subscribers")
      .withIndex("email", (q) => q.eq("email", marker))
      .first();
    if (subscriber !== null) {
      await ctx.db.delete(subscriber._id);
      summary.subscriberDeleted = true;
    }

    // 2. Mailbox entries about this email — delivered TO the email
    //    (subscriber-code / subscriber-notice rows), payment rows that carry
    //    it in `subscriberEmail`, and subscription/operator rows that mention
    //    it in their subject or body. Skipped entirely for account-only
    //    cleanup (operator e2e), so real operator audit history is preserved.
    if (mailbox !== false) {
      const mailboxRows = await ctx.db.query("operatorMailbox").collect();
      for (const row of mailboxRows) {
        const mentions =
          row.to.toLowerCase() === marker ||
          (row.subscriberEmail ?? "").toLowerCase() === marker ||
          row.subject.toLowerCase().includes(marker) ||
          row.body.toLowerCase().includes(marker);
        if (!mentions) continue;
        // Purge the payment-confirmation file from storage along with the row.
        if (row.attachmentStorageId) {
          await ctx.storage.delete(row.attachmentStorageId);
          summary.attachmentsPurged += 1;
        }
        await ctx.db.delete(row._id);
        summary.mailboxDeleted += 1;
      }
    }

    // 3. Auth traces — the sign-up account created with the same email. For
    //    an e2e user who traded, every trading row is swept first so no
    //    orphaned accounts/trades/settings remain behind.
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", marker))
      .first();
    if (user !== null) {
      // Trading + broker rows (all userId-indexed) — trades/signals first
      // (they reference accounts/trades), then the rest.
      for (const table of [
        "trades",
        "signals",
        "guardEvents",          "signalCycles",
          "cycleStats",
          "tradeRoutes",
        "brokerConnections",
        "credentialVault",
        "accounts",
        "settings",
      ] as const) {
        const rows = await ctx.db
          .query(table)
          .withIndex("by_user", (q) => q.eq("userId", user._id))
          .collect();
        for (const row of rows) {
          await ctx.db.delete(row._id);
        }
      }
      // authAccounts is indexed by [userId, provider] — a prefix equality on
      // userId matches every provider's account for this user.
      const accounts = await ctx.db
        .query("authAccounts")
        .withIndex("userIdAndProvider", (q) => q.eq("userId", user._id))
        .collect();
      for (const account of accounts) {
        await ctx.db.delete(account._id);
        summary.authAccountsDeleted += 1;
      }
      const sessions = await ctx.db
        .query("authSessions")
        .withIndex("userId", (q) => q.eq("userId", user._id))
        .collect();
      for (const session of sessions) {
        await ctx.db.delete(session._id);
        summary.authSessionsDeleted += 1;
      }
      await ctx.db.delete(user._id);
      summary.usersDeleted = 1;
    }

    return summary;
  },
});
