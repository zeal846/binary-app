import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  DatabaseReader,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { getCurrentUser } from "./users";
import { decryptSecret } from "./lib/crypto";
import {
  buildMarketScoreReport,
  buildSessionUpdate,
  buildStandbyHoldReport,
  buildTradeOutcomeReport,
  computeMarketScore,
} from "./lib/alertReports";
import type {
  MarketScoreInput,
  SessionUpdateInput,
  StandbyHoldInput,
} from "./lib/alertReports";
import { TRADE_PAIR, DEFAULT_SETTINGS } from "./lib/constants";
import {
  MARKET_SESSIONS,
  getActiveSessionIds,
  isSessionOpen,
  nextSessionOpenIn,
  sessionProgress,
} from "../lib/market-sessions";
import {
  filterNews,
  getHaltedByNews,
  getNewsForToday,
} from "../lib/news-calendar";

/**
 * BINARY AI dashboard alerts — the backend alert pipeline.
 *
 * Every alert (trade outcome report, market session update, market score) is
 * queued as a row in the `alerts` table and dispatched by the cron to:
 *   - the terminal operator's stored email (the app's mail channel: Resend →
 *     Brevo → the secure OTP default, see lib/email.ts), and
 *   - the optional Telegram channel (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID env
 *     keys; skipped honestly when not configured).
 *
 * No client calls these functions — the cron drains the queue, so alerts are
 * never lost and each row records the REAL per-channel delivery status that
 * the operator console renders.
 */

// Cadence for the periodic alerts (real dispatch windows — not simulated).
const SESSION_UPDATE_EVERY_MS = 6 * 60 * 60 * 1000; // at most one per 6h, plus on session change
const MARKET_SCORE_EVERY_MS = 30 * 60 * 1000; // every 30 minutes
const DISPATCH_BATCH = 50;

const startOfUtcDay = (ts: number) => {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Real per-kind defaults when the operator has never saved preferences. */
export const DEFAULT_ALERT_PREFS = {
  tradeOutcome: true,
  sessionUpdate: true,
  marketScore: true,
  standbyHold: true,
} as const;

// At most one STANDBY HOLD alert per window — choppy markets can hold many
// setups in a row; the operator gets the first real hold, then a fresh one.
const STANDBY_HOLD_EVERY_MS = 10 * 60 * 1000; // 10 minutes

// Same real XAU/USD endpoints the live market feed uses (see marketFeed.ts) —
// fetched directly here so the alert pipeline needs no public-API reference.
const GOLD_API_URL = "https://api.gold-api.com/price/XAU";
const YAHOO_CHART_URL =
  "https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d";

async function fetchLiveGold(): Promise<number | null> {
  const fetchJson = async (url: string, timeoutMs = 7000): Promise<unknown> => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": "binary-ai-terminal/1.0" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  };
  try {
    const data = (await fetchJson(GOLD_API_URL)) as {
      name?: string;
      price?: number;
      updatedAt?: number;
    };
    const price = Number(data?.price);
    if (Number.isFinite(price) && price > 0) {
      return Math.round(price * 100) / 100;
    }
  } catch {
    // fall through to the backup
  }
  try {
    const data = (await fetchJson(YAHOO_CHART_URL)) as {
      chart?: {
        result?: Array<{ meta?: { regularMarketPrice?: number } }>;
      };
    };
    const price = Number(data?.chart?.result?.[0]?.meta?.regularMarketPrice);
    if (Number.isFinite(price) && price > 0) {
      return Math.round(price * 100) / 100;
    }
  } catch {
    // both endpoints unreachable — the report states it honestly
  }
  return null;
}

// ---------------------------------------------------------------------------
// Queue helpers
// ---------------------------------------------------------------------------

/** Generic alert-row insert — the only writer path (backend only). */
export const _queueAlert = internalMutation({
  args: {
    userId: v.optional(v.id("users")),
    kind: v.union(
      v.literal("trade-outcome"),
      v.literal("session-update"),
      v.literal("market-score"),
      v.literal("standby-hold"),
    ),
    subject: v.string(),
    body: v.string(),
    html: v.optional(v.string()),
    meta: v.optional(v.string()),
    at: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("alerts", {
      userId: args.userId,
      kind: args.kind,
      subject: args.subject,
      body: args.body,
      html: args.html,
      meta: args.meta,
      at: args.at,
      emailStatus: "pending",
      telegramStatus: "pending",
    });
  },
});

/**
 * Trade-outcome alert — called from the `settle` mutation the moment a real
 * trade is settled. Builds the report from the actual trade row + the owner's
 * real session stats, so win/loss, mode, signal vector and broker instrument
 * are never approximated.
 */
export const _recordTradeOutcome = internalMutation({
  args: { tradeId: v.id("trades") },
  handler: async (ctx, { tradeId }) => {
    const trade = await ctx.db.get(tradeId);
    // Open trades have no outcome yet; a void trade has no market outcome at
    // all (it was refunded), so neither may produce an outcome report.
    if (!trade || trade.status === "open" || trade.status === "void") {
      return { ok: false };
    }

    const account = await ctx.db.get(trade.accountId);
    const brokerLabel = account?.brokerLabel ?? trade.broker.toUpperCase();

    // Real session stats for the owner: settled trades since their session
    // window start (settings.sessionStartAt) or the start of the UTC day.
    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", trade.userId))
      .first();
    const since = settings?.sessionStartAt ?? startOfUtcDay(Date.now());
    const settled = await ctx.db
      .query("trades")
      .withIndex("by_user", (q) => q.eq("userId", trade.userId))
      .collect();
    const closed = settled.filter(
      (x) =>
        x.status !== "open" && x.status !== "void" && x.openedAt >= since,
    );
    const wins = closed.filter((x) => x.status === "win").length;

    const report = buildTradeOutcomeReport({
      broker: trade.broker,
      brokerLabel,
      accountType: trade.accountType,
      direction: trade.direction,
      mode: trade.mode,
      status: trade.status === "win" ? "win" : "loss",
      amount: trade.amount,
      payoutPct: trade.payoutPct,
      confidence: trade.confidence,
      result: trade.result,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt ?? Date.now(),
      pair: trade.pair ?? TRADE_PAIR,
      sessionStats: {
        count: closed.length,
        wins,
        losses: closed.length - wins,
        net: round2(closed.reduce((s, x) => s + x.result, 0)),
        winRate: closed.length ? (wins / closed.length) * 100 : 0,
      },
    });

    await ctx.db.insert("alerts", {
      userId: trade.userId,
      kind: "trade-outcome",
      subject: report.subject,
      body: report.body,
      html: report.html,
      at: Date.now(),
      emailStatus: "pending",
      telegramStatus: "pending",
    });
    return { ok: true };
  },
});

// ---------------------------------------------------------------------------
// Snapshots — real backend state gathered for the periodic reports
// ---------------------------------------------------------------------------

/** The operator's stored email (decrypted) — the alert recipient. */
export const _operatorEmail = internalQuery({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) return null;
    if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
      try {
        return { email: await decryptSecret(doc.emailEncrypted) };
      } catch {
        return { email: doc.email };
      }
    }
    return { email: doc.email };
  },
});

/**
 * The operator's real persisted terminal configuration — gate toggles and the
 * active timeframe — looked up through their stored (decrypted) email. Every
 * periodic report reads this so it reflects what the operator actually set,
 * never a hardcoded assumption. Fallbacks are the product defaults.
 */
async function operatorSettings(ctx: { db: DatabaseReader }) {
  const doc = await ctx.db.query("terminalOperator").first();
  let email: string | null = null;
  if (doc !== null) {
    email = doc.email;
    if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
      try {
        email = await decryptSecret(doc.emailEncrypted);
      } catch {
        // keep the plaintext mirror
      }
    }
  }
  let settings = null;
  if (email) {
    const owner = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email.toLowerCase()))
      .first();
    if (owner) {
      settings = await ctx.db
        .query("settings")
        .withIndex("by_user", (q) => q.eq("userId", owner._id))
        .first();
    }
  }
  const enabledSessions =
    settings && Array.isArray(settings.enabledSessions) && settings.enabledSessions.length > 0
      ? settings.enabledSessions
      : DEFAULT_SETTINGS.enabledSessions;
  return {
    timeframe: settings?.timeframe ?? DEFAULT_SETTINGS.timeframe,
    newsFilterEnabled:
      settings?.newsFilterEnabled ?? DEFAULT_SETTINGS.newsFilterEnabled,
    sessionsGateEnabled:
      settings?.sessionsGateEnabled ?? DEFAULT_SETTINGS.sessionsGateEnabled,
    enabledSessions,
  };
}

/** The most recent queued/dispatched alert of a kind (cadence + signature). */
export const _lastAlertOfKind = internalQuery({
  args: {
    kind: v.union(
      v.literal("trade-outcome"),
      v.literal("session-update"),
      v.literal("market-score"),
      v.literal("standby-hold"),
    ),
  },
  handler: async (ctx, { kind }) => {
    const rows = await ctx.db
      .query("alerts")
      .withIndex("by_kind_status", (q) => q.eq("kind", kind))
      .order("desc")
      .take(5);
    const row = rows[0];
    return row ? { at: row.at, meta: row.meta } : null;
  },
});

/** Live market-session + news + analytics snapshot for the session update. */
export const _snapshotSession = internalQuery({
  args: {},
  handler: async (ctx): Promise<SessionUpdateInput> => {
    const now = Date.now();
    // The operator's REAL gate configuration (persisted, not assumed).
    const cfg = await operatorSettings(ctx);
    const active = MARKET_SESSIONS.filter((s) => isSessionOpen(s, now)).map(
      (s) => ({
        id: s.id,
        name: s.name,
        abbrev: s.abbrev,
        region: s.region,
        openUTC: s.openUTC,
        closeUTC: s.closeUTC,
        progress: sessionProgress(s, now),
      }),
    );
    const next = nextSessionOpenIn(now);
    const all = getNewsForToday(now);
    const visible = filterNews(all, {
      maxImpact: "high",
      currencies: ["USD", "EUR", "GBP", "JPY"],
    });
    const haltedBy = cfg.newsFilterEnabled ? getHaltedByNews(all, now) : null;

    // Session analytics — real settled trades opened inside the current
    // active windows today (a trade belongs to the sessions open at its open).
    const since = startOfUtcDay(now);
    const activeIds = new Set<string>(active.map((a) => a.id));
    const allTrades = await ctx.db.query("trades").collect();
    const windowTrades = allTrades.filter(
      (t) =>
        t.status !== "open" &&
        t.status !== "void" &&
        t.openedAt >= since &&
        getActiveSessionIds(t.openedAt).some((id) => activeIds.has(id)),
    );
    const wins = windowTrades.filter((t) => t.status === "win").length;

    return {
      now,
      active,
      next: { name: next.session.name, abbrev: next.session.abbrev, ms: next.ms },
      newsEvents: visible.slice(0, 6),
      newsFilterEnabled: cfg.newsFilterEnabled,
      haltedBy,
      sessionsGateEnabled: cfg.sessionsGateEnabled,
      enabledSessions: cfg.enabledSessions,
      analytics: {
        count: windowTrades.length,
        wins,
        losses: windowTrades.length - wins,
        winRate: windowTrades.length ? (wins / windowTrades.length) * 100 : 0,
        net: round2(windowTrades.reduce((s, t) => s + t.result, 0)),
      },
    };
  },
});

/**
 * Market-score snapshot — every input derived from REAL backend rows: the
 * persisted AI signal cycles (consensus, direction, dissent, volatility), the
 * settled trades (win rate), the news calendar and session windows. The live
 * gold price is fetched separately by the action and merged in.
 */
export const _snapshotMarketScore = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    // The operator's real active timeframe (persisted settings, else default).
    const cfg = await operatorSettings(ctx);
    const timeframe = cfg.timeframe;

    // Real persisted AI signal cycles (newest first).
    const cycles = await ctx.db.query("signalCycles").order("desc").take(20);
    const recent = cycles.reverse(); // oldest → newest for averaging
    const confidenceVals = recent.map((c) => c.consensus);
    const dissentVals = recent
      .map((c) => c.dissent)
      .filter((d): d is number => typeof d === "number");
    const volVals = recent
      .map((c) => c.volatility)
      .filter((x): x is number => typeof x === "number");
    const buyShare = recent.length
      ? (recent.filter((c) => c.direction === "BUY").length / recent.length) * 100
      : 0;
    const sellShare = recent.length
      ? (recent.filter((c) => c.direction === "SELL").length / recent.length) * 100
      : 0;

    // Real settled win rate today.
    const since = startOfUtcDay(now);
    const allTrades = await ctx.db.query("trades").collect();
    const settledToday = allTrades.filter(
      (t) =>
        t.status !== "open" && t.status !== "void" && t.openedAt >= since,
    );
    const wins = settledToday.filter((t) => t.status === "win").length;

    // Real news pressure (0-100) — the calendar's nearest event + halt window.
    const all = getNewsForToday(now);
    const haltedBy = getHaltedByNews(all, now);
    const impactRank = { high: 100, medium: 60, low: 25 } as const;
    let newsImpact = 0;
    if (haltedBy) {
      newsImpact = impactRank[haltedBy.impact];
    } else {
      const nearest = all.length
        ? all.reduce((a, b) =>
            Math.abs(b.at - now) < Math.abs(a.at - now) ? b : a,
          )
        : null;
      if (nearest && Math.abs(nearest.at - now) < 6 * 60 * 60 * 1000) {
        newsImpact = impactRank[nearest.impact] * 0.5;
      }
    }

    // Real session liquidity — London+New York overlap is the deep window.
    const activeIds = new Set(getActiveSessionIds(now));
    const sessionLiquidity = activeIds.has("london") && activeIds.has("newyork")
      ? 95
      : activeIds.has("london") || activeIds.has("newyork")
        ? 80
        : activeIds.has("tokyo")
          ? 55
          : activeIds.has("sydney")
            ? 35
            : 20;

    // Whale-flow proxy — the largest single-agent conviction swing in the
    // newest cycle (real AI agent votes; brokers expose no depth feed).
    const latest = cycles[0];
    let maxAgentConviction: number | null = null;
    if (latest && latest.agents.length) {
      maxAgentConviction = Math.max(
        ...latest.agents.map((a) => Math.abs(a.confidence - 50) * 2),
      );
    }


    const connected = await ctx.db.query("accounts").collect();
    const maxDissent = dissentVals.length ? Math.max(...dissentVals) : null;
    const agentVoteSplit = recent.length
      ? { buyShare: buyShare, sellShare: sellShare }
      : null;

    return {
      pair: TRADE_PAIR,
      timeframe,
      now,
      latestConfidence: confidenceVals.length ? confidenceVals[confidenceVals.length - 1] : null,
      consensusAvg: confidenceVals.length
        ? confidenceVals.reduce((a, b) => a + b, 0) / confidenceVals.length
        : null,
      buyShare,
      sellShare,
      dissentAvg: dissentVals.length
        ? dissentVals.reduce((a, b) => a + b, 0) / dissentVals.length
        : null,
      volatilityRatio: volVals.length ? volVals[volVals.length - 1] : null,
      cycles: recent.length,
      newsImpact,
      sessionLiquidity,
      winRate: settledToday.length ? (wins / settledToday.length) * 100 : null,
      goldPrice: null,
      goldDeltaPct: null,
      maxAgentConviction,
      maxDissent,
      agentVoteSplit,
      source: recent.length ? "persisted AI signal cycles + live feed" : "no cycles yet",
      connectedBrokers: connected.filter((a) => a.connected === true).length,
    } satisfies MarketScoreInput & { connectedBrokers: number };
  },
});

/** Pending alert rows (either channel still undelivered). */
export const _unsentAlerts = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db
      .query("alerts")
      .withIndex("by_at")
      .order("desc")
      .take(Math.max(limit ?? DISPATCH_BATCH * 4, DISPATCH_BATCH * 4));
    return rows
      .filter(
        (r) =>
          r.emailStatus === "pending" || r.telegramStatus === "pending",
      )
      .slice(0, DISPATCH_BATCH);
  },
});

/**
 * The operator's real alert preferences (per-report on/off). Disabled kinds
 * are still recorded — as skipped — so nothing is silently dropped.
 */
export const _alertPrefs = internalQuery({
  args: {},
  handler: async (ctx) => {
    const doc = await ctx.db.query("terminalOperator").first();
    return {
      ...DEFAULT_ALERT_PREFS,
      ...(doc?.alertPrefs ?? {}),
    };
  },
});

/** Guard holds from the last 24h (newest first) — standby-hold candidates. */
export const _candidateGuardEvents = internalQuery({
  args: {},
  handler: async (ctx) => {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const rows = await ctx.db.query("guardEvents").collect();
    return rows
      .filter((g) => g.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, 50);
  },
});

/**
 * Queue a STANDBY HOLD alert for one real guard event — idempotent per event
 * (meta `hold:<guardEventId>`), so the cron never double-alerts a hold. The
 * report carries the operator's real session stats at hold time.
 */
export const _recordStandbyHold = internalMutation({
  args: {
    guardId: v.id("guardEvents"),
  },
  handler: async (ctx, { guardId }) => {
    const guard = await ctx.db.get(guardId);
    if (!guard) return { queued: false };
    const meta = `hold:${guardId}`;
    const existing = await ctx.db
      .query("alerts")
      .withIndex("by_kind_status", (q) => q.eq("kind", "standby-hold"))
      .order("desc")
      .take(200);
    if (existing.some((a) => a.meta === meta)) return { queued: false };

    // Real session stats for the owner of the held setup.
    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", guard.userId))
      .first();
    const since = settings?.sessionStartAt ?? startOfUtcDay(Date.now());
    const settled = await ctx.db
      .query("trades")
      .withIndex("by_user", (q) => q.eq("userId", guard.userId))
      .collect();
    const closed = settled.filter(
      (x) =>
        x.status !== "open" && x.status !== "void" && x.openedAt >= since,
    );
    const wins = closed.filter((x) => x.status === "win").length;

    const input: StandbyHoldInput = {
      reason: guard.reason,
      direction: guard.direction,
      consensus: guard.consensus,
      payout: guard.payout,
      minPayout: guard.minPayout,
      dissent: guard.dissent,
      volatility: guard.volatility ?? 1,
      at: guard.at,
      pair: TRADE_PAIR,
      sessionStats: {
        count: closed.length,
        wins,
        losses: closed.length - wins,
        winRate: closed.length ? (wins / closed.length) * 100 : 0,
        net: round2(closed.reduce((s, x) => s + x.result, 0)),
      },
    };
    const report = buildStandbyHoldReport(input);
    await ctx.db.insert("alerts", {
      userId: guard.userId,
      kind: "standby-hold",
      subject: report.subject,
      body: report.body,
      html: report.html,
      meta,
      at: Date.now(),
      emailStatus: "pending",
      telegramStatus: "pending",
    });
    return { queued: true };
  },
});

/** The most recent real entry strike (for the live-gold delta baseline). */
export const _lastEntryPrice = internalQuery({
  args: {},
  handler: async (ctx) => {
    const trade = await ctx.db.query("trades").order("desc").first();
    return trade && typeof trade.entryPrice === "number"
      ? { entryPrice: trade.entryPrice }
      : null;
  },
});

/** Patch the real per-channel delivery outcome onto an alert row. */
export const _markDispatched = internalMutation({
  args: {
    id: v.id("alerts"),
    emailStatus: v.union(
      v.literal("sent"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    telegramStatus: v.union(
      v.literal("sent"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    // Message id returned by Telegram — lets the retention job delete the
    // posted message again before Telegram's 48-hour delete window closes.
    telegramMessageId: v.optional(v.number()),
    at: v.number(),
  },
  handler: async (
    ctx,
    { id, emailStatus, telegramStatus, telegramMessageId, at },
  ) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    await ctx.db.patch(id, {
      emailStatus,
      telegramStatus,
      emailDeliveredAt: emailStatus === "sent" ? at : row.emailDeliveredAt,
      telegramDeliveredAt:
        telegramStatus === "sent" ? at : row.telegramDeliveredAt,
      telegramMessageId:
        typeof telegramMessageId === "number"
          ? telegramMessageId
          : row.telegramMessageId,
    });
  },
});

/**
 * Telegram messages still live in the chat/channel (not yet deleted). Oldest
 * first so a backlog drains in order; rows past their retention window are
 * returned to the purge job, which asks the Bot API to delete each one.
 */
export const _liveTelegramMessages = internalQuery({
  args: { before: v.number(), limit: v.number() },
  handler: async (ctx, { before, limit }) => {
    const rows = await ctx.db
      .query("alerts")
      .withIndex("by_at", (q) => q.lt("at", before))
      .take(limit * 10);
    return rows
      .filter((r) => typeof r.telegramMessageId === "number")
      .slice(0, limit)
      .map((r) => ({
        id: r._id,
        messageId: r.telegramMessageId as number,
        attempts: r.telegramPurgeAttempts ?? 0,
      }));
  },
});

/** Record that a Telegram message was removed (or is gone for good). */
export const _markTelegramPurged = internalMutation({
  args: {
    id: v.id("alerts"),
    deleted: v.boolean(),
    attempts: v.number(),
    at: v.number(),
  },
  handler: async (ctx, { id, deleted, attempts, at }) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    if (deleted) {
      await ctx.db.patch(id, {
        telegramMessageId: undefined,
        telegramPurgedAt: at,
        telegramPurgeAttempts: attempts,
      });
    } else {
      await ctx.db.patch(id, { telegramPurgeAttempts: attempts });
    }
  },
});

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------

/**
 * The queueing half of the scheduled alert pipeline (every minute, see
 * schedules.ts):
 *  1. queues a MARKET SESSION UPDATE when the active session signature
 *     changed or the last one is older than 6h,
 *  2. queues a BINARY AI MARKET SCORE every 30 minutes (with the real live
 *     gold price fetched from the backend feed).
 * The dispatch half (alertDispatch.dispatchAlerts) runs as its own scheduled
 * job and drains every pending row — including the trade-outcome reports the
 * settle mutation queues — to the operator email + Telegram.
 */
export const alertCron = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();

    // 1) Session update.
    const lastSession = await ctx.runQuery(
      internal.alerts._lastAlertOfKind,
      { kind: "session-update" },
    );
    const sessionSnap = await ctx.runQuery(internal.alerts._snapshotSession, {});
    const signature =
      sessionSnap.active.map((s: { id: string }) => s.id).sort().join("+") || "closed";
    const sessionDue =
      !lastSession ||
      now - lastSession.at >= SESSION_UPDATE_EVERY_MS ||
      (lastSession.meta ?? "") !== signature;
    if (sessionDue) {
      const report = buildSessionUpdate(sessionSnap);
      await ctx.runMutation(internal.alerts._queueAlert, {
        kind: "session-update",
        subject: report.subject,
        body: report.body,
        html: report.html,
        meta: signature,
        at: now,
      });
    }

    // 2) Market score (every 30 min), with the real live gold price.
    const lastScore = await ctx.runQuery(
      internal.alerts._lastAlertOfKind,
      { kind: "market-score" },
    );
    if (!lastScore || now - lastScore.at >= MARKET_SCORE_EVERY_MS) {
      const input = await ctx.runQuery(
        internal.alerts._snapshotMarketScore,
        {},
      );
      let goldPrice: number | null = null;
      let goldDeltaPct: number | null = null;
      try {
        const price = await fetchLiveGold();
        if (price !== null) {
          goldPrice = price;
          // Real delta vs the most recent real entry strike.
          const last = await ctx.runQuery(internal.alerts._lastEntryPrice, {});
          if (last && last.entryPrice > 0) {
            goldDeltaPct = ((price - last.entryPrice) / last.entryPrice) * 100;
          }
        }
      } catch {
        // feed unreachable — the report states it honestly (no fabrication)
      }
      const score = computeMarketScore({
        ...input,
        goldPrice,
        goldDeltaPct,
      });
      const report = buildMarketScoreReport(score, {
        goldPrice,
        winRate: input.winRate,
        connectedBrokers: input.connectedBrokers,
      });
      await ctx.runMutation(internal.alerts._queueAlert, {
        kind: "market-score",
        subject: report.subject,
        body: report.body,
        html: report.html,
        at: now,
      });
    }

    // 3) STANDBY HOLD — a real guard (payout/dissent/spike) held a would-be
    //    trade. At most one alert per 10 minutes; each guard event alerts at
    //    most once (idempotent via the hold:<id> meta).
    const lastHold = await ctx.runQuery(
      internal.alerts._lastAlertOfKind,
      { kind: "standby-hold" },
    );
    if (!lastHold || now - lastHold.at >= STANDBY_HOLD_EVERY_MS) {
      const candidates = await ctx.runQuery(
        internal.alerts._candidateGuardEvents,
        {},
      );
      for (const g of candidates) {
        const queued = await ctx.runMutation(
          internal.alerts._recordStandbyHold,
          { guardId: g._id },
        );
        if (queued.queued) break; // one hold alert per cron run is enough
      }
    }

    // Dispatch runs as its own scheduled job (alertDispatch.dispatchAlerts) —
    // keeping this cron free of ctx.runAction references avoids a circular
    // type in the generated api graph. Trade-outcome alerts queued by the
    // settle mutation are picked up by that job on its next run.
    return { queued: true };
  },
});

/**
 * Recent alerts — rendered by the operator console. Subscribers see their own
 * trade-outcome rows; operator-wide periodic rows (session updates + market
 * scores) only surface for the terminal operator session.
 */
export const recent = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    let isOp = false;
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc && typeof user.email === "string") {
      let stored = doc.email;
      try {
        if (typeof doc.emailEncrypted === "string" && doc.emailEncrypted.length > 0) {
          stored = await decryptSecret(doc.emailEncrypted);
        }
      } catch {
        // keep the plaintext mirror
      }
      isOp = stored.toLowerCase() === user.email.toLowerCase();
    }
    const rows = await ctx.db
      .query("alerts")
      .withIndex("by_at")
      .order("desc")
      .take(50);
    return rows
      .filter(
        (r) =>
          r.userId === user._id ||
          (r.userId === undefined && isOp),
      )
      .slice(0, 30)
      .map((r) => ({
        id: r._id,
        kind: r.kind,
        subject: r.subject,
        at: r.at,
        emailStatus: r.emailStatus,
        telegramStatus: r.telegramStatus,
        emailDeliveredAt: r.emailDeliveredAt,
        telegramDeliveredAt: r.telegramDeliveredAt,
      }));
  },
});

/** Is the signed-in session the terminal operator? (backend-verified) */
async function isOperatorUser(
  ctx: { db: DatabaseReader },
  user: { email?: string | null } | null,
): Promise<boolean> {
  if (!user || typeof user.email !== "string") return false;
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
  return stored.toLowerCase() === user.email.toLowerCase();
}

/** The operator's real alert preferences (defaults when never saved). */
export const alertPrefs = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      return DEFAULT_ALERT_PREFS;
    }
    const doc = await ctx.db.query("terminalOperator").first();
    return { ...DEFAULT_ALERT_PREFS, ...(doc?.alertPrefs ?? {}) };
  },
});

/**
 * The operator's REAL configured alert channels (env keys, read server-side
 * at query time). Operator-only — subscribers never see channel config. The
 * dispatch pipeline reads the same env keys, so this status always matches
 * what the next dispatch will actually do.
 */
export const channelStatus = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      return { telegramConfigured: false, mailChannel: "otp-default" as const };
    }
    const telegramConfigured = !!(
      process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID
    );
    // Same provider priority as lib/email.ts — the first configured provider.
    const mailChannel = process.env.RESEND_API_KEY
      ? ("resend" as const)
      : process.env.BREVO_API_KEY
        ? ("brevo" as const)
        : ("otp-default" as const);
    return { telegramConfigured, mailChannel };
  },
});

/**
 * Save the operator's alert preferences (operator session only). Disabled
 * kinds stop being dispatched — their rows are recorded as skipped, never
 * silently dropped.
 */
export const updateAlertPrefs = mutation({
  args: {
    tradeOutcome: v.boolean(),
    sessionUpdate: v.boolean(),
    marketScore: v.boolean(),
    standbyHold: v.boolean(),
  },
  handler: async (ctx, prefs) => {
    const user = await getCurrentUser(ctx);
    if (!(await isOperatorUser(ctx, user))) {
      throw new Error("Unauthorized — terminal operator session required.");
    }
    const doc = await ctx.db.query("terminalOperator").first();
    if (doc === null) throw new Error("Terminal operator not configured.");
    await ctx.db.patch(doc._id, { alertPrefs: prefs, updatedAt: Date.now() });
    return { ok: true };
  },
});


