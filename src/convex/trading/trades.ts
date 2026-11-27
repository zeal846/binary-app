import { v } from "convex/values";
import { internal } from "../_generated/api";
import { mutation, query } from "../_generated/server";
import { getCurrentUser } from "../users";
import {
  SYNC_FRESH_MS,
  TRADE_PAIR,
  demoSettleDelayMs,
} from "../lib/constants";
import { agentVoteValidator, directionValidator, modeValidator } from "../schema";
import { insertBrokerAction } from "./brokerActions";

/**
 * Place a binary option trade on Gold OTC.
 * - Exactly one open trade per user (server enforced).
 * - Fixed risk per trade — martingale is completely removed.
 * - Balance is debited at open and credited on settle.
 * - A server-owned settlement row is written in the SAME transaction, so the
 *   outcome can never come from the client (see `settle`).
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

    // Server-owned settlement ledger — drawn HERE, on the server, so the
    // client can never read or choose the outcome. The synthetic feed settles
    // from this seed; real-time feeds also get a server-captured strike below.
    const seedBuf = new Uint32Array(1);
    crypto.getRandomValues(seedBuf);
    await ctx.db.insert("tradeSettlements", {
      tradeId,
      userId: user._id,
      seed: seedBuf[0],
    });

    // LIVE and DEMO settle against the genuine market. The strike is captured
    // by the server right now (an action, because it needs a live price), so
    // the client's reported `entryPrice` is never the settlement strike.
    if (feedMode === "live" || feedMode === "demo") {
      await ctx.scheduler.runAfter(
        0,
        internal.trading.settle.captureEntryPrice,
        { tradeId },
      );
    }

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
