import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation, internalQuery } from "../_generated/server";
import { getCurrentUser } from "../users";
import { settledLossAmount } from "../lib/constants";

/**
 * Internal half of server-verified settlement.
 *
 * `trading/trades.ts` exposes two actions — `settle` and `captureEntryPrice` —
 * that need `fetch` (a live price) and therefore cannot run in the mutation
 * runtime. They call the internal queries/mutations here, which own the state
 * and apply the ledger changes. Nothing in this module is reachable from the
 * client: every export is `internal*`.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Resolve the caller's user id (actions have no db of their own). */
export const _resolveUser = internalQuery({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    return user?._id ?? null;
  },
});

/**
 * Everything `settle` needs to decide the outcome server-side: the trade, the
 * caller's feed mode, and the server-owned settlement row (seed + strike).
 */
export const _settleData = internalQuery({
  args: { tradeId: v.id("trades"), userId: v.id("users") },
  handler: async (ctx, { tradeId, userId }) => {
    const trade = await ctx.db.get(tradeId);
    if (!trade || trade.userId !== userId) return null;
    const settlement = await ctx.db
      .query("tradeSettlements")
      .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
      .first();
    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    const feedMode =
      settings?.feedMode === "live" || settings?.feedMode === "demo"
        ? settings.feedMode
        : "simulated";
    return {
      trade,
      feedMode,
      seed: settlement?.seed ?? null,
      serverEntryPrice: settlement?.serverEntryPrice ?? null,
    };
  },
});

/** Whether a strike still needs to be captured for an open trade. */
export const _strikeContext = internalQuery({
  args: { tradeId: v.id("trades") },
  handler: async (ctx, { tradeId }) => {
    const trade = await ctx.db.get(tradeId);
    if (!trade) return null;
    const settlement = await ctx.db
      .query("tradeSettlements")
      .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
      .first();
    return {
      status: trade.status,
      serverEntryPrice: settlement?.serverEntryPrice ?? null,
      hasSettlementRow: settlement !== null,
    };
  },
});

/** Store the server-captured strike for a trade (idempotent, open trades only). */
export const _setServerEntryPrice = internalMutation({
  args: { tradeId: v.id("trades"), price: v.number() },
  handler: async (ctx, { tradeId, price }) => {
    if (!Number.isFinite(price) || price <= 0) return { ok: false as const };
    const trade = await ctx.db.get(tradeId);
    if (!trade || trade.status !== "open") return { ok: false as const };
    const settlement = await ctx.db
      .query("tradeSettlements")
      .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
      .first();
    if (settlement === null) return { ok: false as const };
    if (typeof settlement.serverEntryPrice === "number") {
      return { ok: true as const, already: true };
    }
    await ctx.db.patch(settlement._id, {
      serverEntryPrice: price,
      capturedAt: Date.now(),
    });
    return { ok: true as const, already: false };
  },
});

/**
 * Apply an outcome the server has already decided. Re-checks ownership, the
 * open status and the settle clock inside the transaction so a racing caller
 * can never settle twice or early.
 */
export const _applySettlement = internalMutation({
  args: {
    tradeId: v.id("trades"),
    userId: v.id("users"),
    won: v.boolean(),
    closePrice: v.optional(v.number()),
  },
  handler: async (ctx, { tradeId, userId, won, closePrice }) => {
    const trade = await ctx.db.get(tradeId);
    if (!trade || trade.userId !== userId) throw new Error("Trade not found");
    if (trade.status !== "open") {
      return { ok: false as const, reason: "already settled" };
    }
    if (Date.now() < trade.settleAt) {
      return { ok: false as const, reason: "too early" };
    }

    // Binary options P&L:
    // - Win  → profit paid on the EXECUTED stake (full upside untouched).
    // - Loss → only $1 is ever at risk, for BOTH execution modes (auto and
    //   manual) and for ANY stake size — `settledLossAmount` caps the loss at
    //   LOSS_RISK_CAP so the ledger deducts exactly $1 and refunds the rest.
    const loss = won ? 0 : settledLossAmount(trade.amount);
    const profit = won ? round2((trade.amount * trade.payoutPct) / 100) : -loss;

    await ctx.db.patch(tradeId, {
      status: won ? "win" : "loss",
      result: profit,
      exitPrice: closePrice,
      closedAt: Date.now(),
    });

    const account = await ctx.db.get(trade.accountId);
    if (account) {
      // On a win the stake comes back with the profit. On a loss the stake
      // stays debited — except the part above the $1 risk cap, which is
      // refunded here (trade.amount + profit === amount - 1), so any trade
      // can never lose more than $1.
      const balance = won
        ? account.balance + trade.amount + profit
        : account.balance + (trade.amount + profit);
      await ctx.db.patch(account._id, {
        balance,
        updatedAt: Date.now(),
      });
    }

    // Queue the BINARY AI TRADE OUTCOME REPORT — the cron dispatches it to
    // the operator's email + the Telegram channel with the real outcome and
    // the owner's real session stats. Same transaction as the settlement, so
    // an alert can never be lost even if the client closes right after.
    await ctx.runMutation(internal.alerts._recordTradeOutcome, { tradeId });

    return { ok: true as const, won, result: profit, closePrice };
  },
});
