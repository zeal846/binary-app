import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalAction } from "../_generated/server";
import {
  fetchServerGoldPrice,
  outcomeFromPrices,
  syntheticOutcomeFromSeed,
} from "../lib/settlement";

/**
 * Server-verified settlement — kept in its OWN module so the `place` mutation
 * can schedule `captureEntryPrice` without a same-module reference (which
 * would create a circular type in the generated api graph).
 *
 * The client supplies ONLY the trade id. It never names the outcome:
 *   - live/demo feed: the server fetches the real XAU/USD close price and
 *     compares it with the strike it captured at open (`serverEntryPrice`).
 *     If either side is unavailable the trade is NOT settled — no invented
 *     prices, no guessing.
 *   - simulated feed: the outcome comes from the seed the server drew at
 *     placement and stored in `tradeSettlements`. The client cannot see it.
 */

/** The settlement result the terminal renders. */
type SettleResult =
  | { ok: false; reason: string }
  | { ok: true; won: boolean; result: number; closePrice?: number };

export const settle = action({
  args: {
    tradeId: v.id("trades"),
    // BACKWARD COMPATIBILITY ONLY: terminals built before server-side
    // settlement still send their claimed outcome. It is accepted so a live
    // frontend keeps settling during a rollout, and IGNORED — the outcome is
    // always derived below. Remove once every client sends only `tradeId`.
    won: v.optional(v.boolean()),
  },
  handler: async (ctx, { tradeId }): Promise<SettleResult> => {
    const userId = await ctx.runQuery(
      internal.trading.tradesInternal._resolveUser,
      {},
    );
    if (!userId) throw new Error("Not authenticated");

    const data = await ctx.runQuery(
      internal.trading.tradesInternal._settleData,
      { tradeId, userId },
    );
    if (!data) throw new Error("Trade not found");
    if (data.trade.status !== "open") {
      return { ok: false, reason: "already settled" };
    }
    if (Date.now() < data.trade.settleAt) {
      return { ok: false, reason: "too early" };
    }

    const realFeed = data.feedMode === "live" || data.feedMode === "demo";
    if (realFeed) {
      // Genuine market settlement — the server fetches the close itself.
      const close = await fetchServerGoldPrice();
      if (close === null) {
        return { ok: false, reason: "price unavailable" };
      }
      const strike = data.serverEntryPrice ?? data.trade.entryPrice;
      if (typeof strike !== "number" || !(strike > 0)) {
        return { ok: false, reason: "strike unavailable" };
      }
      const won = outcomeFromPrices({
        direction: data.trade.direction,
        strike,
        close,
      });
      const applied = await ctx.runMutation(
        internal.trading.tradesInternal._applySettlement,
        { tradeId, userId, won, closePrice: close },
      );
      return applied;
    }

    // Synthetic feed — server-drawn seed, never the client's claim.
    if (data.seed === null) {
      return { ok: false, reason: "settlement seed unavailable" };
    }
    const won = syntheticOutcomeFromSeed({
      seed: data.seed,
      confidence: data.trade.confidence,
    });
    const applied = await ctx.runMutation(
      internal.trading.tradesInternal._applySettlement,
      { tradeId, userId, won },
    );
    return applied;
  },
});

/**
 * Capture the server-side strike for a freshly opened live/demo trade.
 * Scheduled by `place` in the same transaction that opens the trade.
 */
export const captureEntryPrice = internalAction({
  args: { tradeId: v.id("trades") },
  handler: async (
    ctx,
    { tradeId },
  ): Promise<{ ok: boolean; already?: boolean; reason?: string }> => {
    const row = await ctx.runQuery(
      internal.trading.tradesInternal._strikeContext,
      { tradeId },
    );
    if (!row || row.status !== "open") return { ok: false };
    if (!row.hasSettlementRow) return { ok: false };
    if (typeof row.serverEntryPrice === "number") {
      return { ok: true, already: true };
    }
    const price = await fetchServerGoldPrice();
    if (price === null) return { ok: false, reason: "price unavailable" };
    return await ctx.runMutation(
      internal.trading.tradesInternal._setServerEntryPrice,
      { tradeId, price },
    );
  },
});
