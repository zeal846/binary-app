import { v } from "convex/values";
import { internal } from "../_generated/api";
import { mutation, query } from "../_generated/server";
import { getCurrentUser } from "../users";
import {
  SYNC_FRESH_MS,
  TRADE_PAIR,
  demoSettleDelayMs,
  settledLossAmount,
} from "../lib/constants";
import { agentVoteValidator, directionValidator, modeValidator } from "../schema";
import { insertBrokerAction } from "./brokerActions";

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Place a binary option trade on Gold OTC.
 * - Exactly one open trade per user (server enforced).
 * - Fixed risk per trade — martingale is completely removed.
 * - Balance is debited at open and credited on settle.
 */
export const place = mutation({
  args: {
    accountId: v.id("accounts"),
    direction: directionValidator,
    amount: v.number(),
    expirySeconds: v.number(),
    pair: v.optional(v.string()),
    confidence: v.number(),
    // Agent-weight share opposing the entry direction (0-100) — lets
    // analytics prove whether split boards (high dissent) lose more.
    dissent: v.optional(v.number()),
    payoutPct: v.number(),
    agents: v.array(agentVoteValidator),
    entryPrice: v.optional(v.number()),
    // Live ATR volatility ratio at open — lets analytics bucket win rates by
    // market regime (calm vs normal vs choppy).
    entryVolatility: v.optional(v.number()),
    // How this trade was executed: auto (non-physical call) or manual
    // (physical click). Stored so analytics can label the mechanism truthfully.
    mode: v.optional(modeValidator),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const account = await ctx.db.get(args.accountId);
    if (!account || account.userId !== user._id) throw new Error("Account not found");

    // Feed-mode gate (server-enforced):
    //   - SIMULATED feed works ONLY on the local demo account (demo balance
    //     not yet matched to a broker).
    //   - DEMO feed works ONLY on the demo account AND only while its
    //     real-time demo balance is synchronously connected (the ledger was
    //     matched to the broker balance within the freshness window).
    //   - LIVE feed works for broker demo/live accounts ONLY when their
    //     real-time balances are synchronously connected.
    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();
    const feedMode =
      settings?.feedMode === "live" || settings?.feedMode === "demo"
        ? settings.feedMode
        : "simulated";
    if (feedMode === "simulated" && account.accountType !== "demo") {
      throw new Error(
        "The simulated feed only works on the local demo account — switch to the demo account or toggle the live feed.",
      );
    }
    if (feedMode === "demo") {
      if (account.accountType !== "demo") {
        throw new Error(
          "The demo feed only works on the demo account — switch to the demo account before trading it.",
        );
      }
      const synced =
        account.connected === true &&
        typeof account.syncedAt === "number" &&
        Date.now() - account.syncedAt <= SYNC_FRESH_MS;
      if (!synced) {
        throw new Error(
          "The demo feed needs this broker account's real-time demo balance synchronously connected — sync it from the terminal (S) before trading it.",
        );
      }
    }
    if (feedMode === "live") {
      const synced =
        account.connected === true &&
        typeof account.syncedAt === "number" &&
        Date.now() - account.syncedAt <= SYNC_FRESH_MS;
      if (!synced) {
        throw new Error(
          "The live feed needs this broker account's real-time balance synchronously connected — sync it from the terminal (S) before trading it.",
        );
      }
      // Live feed daily trade limit — only subscribers are capped.
      // The operator (terminalOperator email) is always unlimited.
      const sub = await ctx.db
        .query("subscribers")
        .withIndex("email", (q) =>
          q.eq("email", (user.email ?? "").toLowerCase()),
        )
        .first();
      if (sub) {
        const today = new Date().toISOString().slice(0, 10);
        let used = sub.liveTradesUsedToday ?? 0;
        if (sub.liveTradesResetDate !== today) {
          used = 0;
          await ctx.db.patch(sub._id, {
            liveTradesUsedToday: 0,
            liveTradesResetDate: today,
          });
        }
        const limit = sub.liveTradeLimitPerDay ?? 10;
        if (used >= limit) {
          throw new Error(
            `Daily live feed trade limit reached (${limit}/${limit} today). Contact the operator to increase your limit.`,
          );
        }
        // Reserve this slot — increment the counter atomically.
        await ctx.db.patch(sub._id, { liveTradesUsedToday: used + 1 });
      }
    }

    const open = await ctx.db
      .query("trades")
      .withIndex("by_user_status", (q) =>
        q.eq("userId", user._id).eq("status", "open"),
      )
      .first();
    if (open) throw new Error("One trade at a time — an open trade is already running.");

    if (args.amount < 1) throw new Error("Minimum risk is $1.");
    if (args.amount > account.balance) throw new Error("Insufficient balance for this trade.");
    if (args.confidence < 0 || args.confidence > 100) throw new Error("Invalid confidence value.");

    const now = Date.now();
    await ctx.db.patch(account._id, {
      balance: account.balance - args.amount,
      updatedAt: now,
    });

    const tradeId = await ctx.db.insert("trades", {
      userId: user._id,
      accountId: account._id,
      broker: account.broker,
      accountType: account.accountType,
      pair: args.pair ?? TRADE_PAIR,
      direction: args.direction,
      amount: args.amount,
      payoutPct: args.payoutPct,
      expirySeconds: args.expirySeconds,
      confidence: args.confidence,
      dissent: args.dissent,
      mode: args.mode ?? "auto",
      entryPrice: args.entryPrice,
      entryVolatility: args.entryVolatility,
      status: "open",
      result: 0,
      openedAt: now,
      settleAt: now + demoSettleDelayMs(args.expirySeconds),
    });

    // Overlay Bridge — command the broker's cabinet to perform the SAME
    // execution: physical clicks for manual trades, non-physical programmatic
    // clicks for auto trades. The broker-side userscript picks this up on its
    // next /overlay-state poll, executes it on the real page (Gold OTC +
    // timeframe + amount + direction) and reports back through
    // POST /action-result. Written inside the SAME transaction so the broker
    // leg is never lost even if the client closes right after placing.
    // Derive the overlay timeframe label from expirySeconds so the broker
    // userscript can select the correct expiry on the cabinet.
    const SECONDS_TO_TF: Record<number, string> = { 10: '10s', 30: '30s', 60: '1m', 180: '3m', 300: '5m', 600: '10m' };
    await insertBrokerAction(ctx, {
      userId: user._id,
      broker: account.broker,
      type: "placeTrade",
      mode: args.mode ?? "auto",
      payload: {
        direction: args.direction,
        amount: args.amount,
        expirySeconds: args.expirySeconds,
        timeframe: SECONDS_TO_TF[args.expirySeconds] ?? '30s',
        payoutPct: args.payoutPct,
        pair: args.pair ?? TRADE_PAIR,
        accountType: account.accountType,
      },
    });

    await ctx.db.insert("signals", {
      userId: user._id,
      tradeId,
      direction: args.direction,
      consensus: args.confidence,
      agents: args.agents,
      timestamp: now,
    });

    return { tradeId };
  },
});

/**
 * Settle an open trade whose demo settle time has passed.
 * The outcome (won) is determined by the simulated market candle that was
 * generated for this expiry.
 */
export const settle = mutation({
  args: { tradeId: v.id("trades"), won: v.boolean() },
  handler: async (ctx, { tradeId, won }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const trade = await ctx.db.get(tradeId);
    if (!trade || trade.userId !== user._id) throw new Error("Trade not found");
    if (trade.status !== "open") return { ok: false, reason: "already settled" };
    if (Date.now() < trade.settleAt) return { ok: false, reason: "too early" };

    // Binary options P&L:
    // - Win  → profit paid on the EXECUTED stake (full upside untouched).
    // - Loss → only $1 is ever at risk, for BOTH execution modes (auto and
    //   manual) and for ANY stake size — `settledLossAmount` caps the loss at
    //   LOSS_RISK_CAP so the ledger deducts exactly $1 and refunds the rest.
    const loss = won ? 0 : settledLossAmount(trade.amount);
    const profit = won
      ? round2((trade.amount * trade.payoutPct) / 100)
      : -loss;

    await ctx.db.patch(tradeId, {
      status: won ? "win" : "loss",
      result: profit,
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

    return { ok: true, result: profit };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("trades")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(50);
  },
});
