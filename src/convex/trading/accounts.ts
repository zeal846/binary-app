import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { getCurrentUser } from "../users";
import {
  BROKERS,
  DEMO_START_BALANCE,
  LIVE_START_BALANCE,
  normalizeBalance,
} from "../lib/constants";

/**
 * Create (or re-connect) the demo + live account rows for a broker.
 * Every broker gets its own independent demo/live balance so the UI always
 * shows the balance of the currently connected broker account.
 */
export const ensure = mutation({
  args: { broker: v.string() },
  handler: async (ctx, { broker }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const meta = BROKERS.find((b) => b.id === broker);
    if (!meta) throw new Error("Unknown broker");

    const now = Date.now();
    for (const accountType of ["demo", "live"] as const) {
      const existing = await ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", user._id)
            .eq("broker", broker)
            .eq("accountType", accountType),
        )
        .first();

      if (!existing) {
        const initialBalance =
          accountType === "demo" ? DEMO_START_BALANCE : LIVE_START_BALANCE;
        await ctx.db.insert("accounts", {
          userId: user._id,
          broker,
          brokerLabel: meta.label,
          accountType,
          balance: initialBalance,
          initialBalance,
          connected: true,
          syncedAt: now,
          syncedFrom: "manual",
          updatedAt: now,
        });
      } else if (!existing.connected) {
        await ctx.db.patch(existing._id, { connected: true, syncedAt: now, syncedFrom: "manual", updatedAt: now });
      }
    }
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("accounts")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
  },
});

/**
 * Set a demo/live balance to match the value shown in the broker's cabinet.
 *
 * Binary brokers (Pocket Option included) expose no public balance API, so
 * this is the only real "sync" path: the user reads their balance in the
 * cabinet the app opens, enters it here, and the ledger tracks P&L on top of
 * the real number from then on. `initialBalance` moves with it so a reset
 * returns to the broker-matched value instead of the artificial default.
 * The row is stamped as broker-matched (syncedAt/syncedFrom = "manual") so
 * the terminal can show "matched via …" and count trades settled since.
 */
export const setBalance = mutation({
  args: { accountId: v.id("accounts"), balance: v.number() },
  handler: async (ctx, { accountId, balance }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const account = await ctx.db.get(accountId);
    if (!account || account.userId !== user._id) throw new Error("Account not found");
    const normalized = normalizeBalance(balance);
    if (normalized <= 0) throw new Error("Balance must be greater than 0.");
    const now = Date.now();
    await ctx.db.patch(accountId, {
      balance: normalized,
      initialBalance: normalized,
      updatedAt: now,
      syncedAt: now,
      syncedFrom: "manual",
    });
    return { ok: true, balance: normalized };
  },
});

/** Reset a demo/live balance back to its starting value. */
export const resetAccount = mutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, { accountId }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const account = await ctx.db.get(accountId);
    if (!account || account.userId !== user._id) throw new Error("Account not found");
    await ctx.db.patch(accountId, {
      balance: account.initialBalance,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});
