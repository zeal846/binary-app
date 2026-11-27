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
 *     compares it with the strike it captured itself at open
 *     (`serverEntryPrice`). Without a SERVER strike there is no settlement —
 *     the client's reported entry price is never used as the strike.
 *   - simulated feed: the outcome comes from the seed the server drew at
 *     placement and stored in `tradeSettlements`. The client cannot see it.
 *
 * `settleStale` closes trades whose terminal never came back to settle them
 * (closed tab, lost connection, failed strike capture) so the "one trade at a
 * time" guarantee can never leave a user locked out.
 */

/** Grace after `settleAt` before the sweep closes a trade nobody settled. */
const STALE_GRACE_MS = 15_000;
/** Trades handled per sweep run — keeps a single cron run's IO flat. */
const SWEEP_BATCH = 20;
/** Attempts (with backoff) to capture the server strike for a fresh trade. */
const CAPTURE_ATTEMPTS = 3;
const CAPTURE_BACKOFF_MS = [1_500, 5_000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    // always derived below.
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
      // Genuine market settlement — the server fetches the close itself and
      // settles ONLY against a strike it captured itself. The client-reported
      // `entryPrice` is deliberately NOT a fallback: a trade whose server
      // strike is missing is left to the settlement sweep, which refunds it
      // as void rather than inventing an outcome.
      const strike = data.serverEntryPrice;
      if (typeof strike !== "number" || !(strike > 0)) {
        return { ok: false, reason: "strike unavailable" };
      }
      const close = await fetchServerGoldPrice();
      if (close === null) {
        return { ok: false, reason: "price unavailable" };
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
 * Scheduled by `place` in the same transaction that opens the trade, and
 * retried here with a short backoff (an action cannot be re-scheduled by
 * itself without a circular type reference).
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
    let price: number | null = null;
    for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await sleep(CAPTURE_BACKOFF_MS[attempt - 1] ?? 5_000);
      }
      price = await fetchServerGoldPrice();
      if (price !== null) break;
    }
    if (price === null) return { ok: false, reason: "price unavailable" };
    return await ctx.runMutation(
      internal.trading.tradesInternal._setServerEntryPrice,
      { tradeId, price },
    );
  },
});

/**
 * Automatic settlement sweep (cron, every 2 minutes).
 *
 * Closes every trade that reached `settleAt + 15s` while still open — the
 * terminal may have been closed, refreshed or lost its connection before it
 * called `settle`, and a trade left open blocks the owner's next entry.
 *
 * Honest rules, no invention:
 *   - simulated feed → the server-drawn seed decides (a legacy trade with no
 *     seed row gets a fresh server seed drawn now — same engine, same odds).
 *   - live/demo with a server strike → the real close price decides.
 *   - live/demo WITHOUT a server strike → void: the stake is refunded in full
 *     and the row is closed, because no server-verified outcome exists.
 */
export const settleStale = internalAction({
  args: { limit: v.optional(v.number()) },
  handler: async (
    ctx,
    { limit },
  ): Promise<{
    ok: boolean;
    at: number;
    scanned: number;
    settled: number;
    voided: number;
    deferred: number;
  }> => {
    const now = Date.now();
    const rows = await ctx.runQuery(
      internal.trading.tradesInternal._staleTrades,
      {
        before: now - STALE_GRACE_MS,
        limit: Math.min(Math.max(limit ?? SWEEP_BATCH, 1), 50),
      },
    );
    const summary = {
      scanned: rows.length,
      settled: 0,
      voided: 0,
      deferred: 0,
    };
    // One live price read serves every real-feed trade in this run.
    let closePrice: number | null | undefined;

    for (const row of rows) {
      const realFeed = row.feedMode === "live" || row.feedMode === "demo";
      if (realFeed) {
        if (typeof row.serverEntryPrice !== "number" || !(row.serverEntryPrice > 0)) {
          const voided = await ctx.runMutation(
            internal.trading.tradesInternal._voidTrade,
            {
              tradeId: row.tradeId,
              reason: "no server strike captured at entry",
            },
          );
          if (voided.ok) summary.voided += 1;
          else summary.deferred += 1;
          continue;
        }
        if (closePrice === undefined) closePrice = await fetchServerGoldPrice();
        if (closePrice === null) {
          summary.deferred += 1;
          continue;
        }
        const won = outcomeFromPrices({
          direction: row.direction,
          strike: row.serverEntryPrice,
          close: closePrice,
        });
        const applied = await ctx.runMutation(
          internal.trading.tradesInternal._applySettlement,
          { tradeId: row.tradeId, userId: row.userId, won, closePrice },
        );
        if (applied.ok) summary.settled += 1;
        else summary.deferred += 1;
        continue;
      }

      const seed = await ctx.runMutation(
        internal.trading.tradesInternal._ensureSeed,
        { tradeId: row.tradeId },
      );
      if (seed.seed === null) {
        summary.deferred += 1;
        continue;
      }
      const won = syntheticOutcomeFromSeed({
        seed: seed.seed,
        confidence: row.confidence,
      });
      const applied = await ctx.runMutation(
        internal.trading.tradesInternal._applySettlement,
        { tradeId: row.tradeId, userId: row.userId, won },
      );
      if (applied.ok) summary.settled += 1;
      else summary.deferred += 1;
    }

    return { ok: true, at: now, ...summary };
  },
});
