import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "../_generated/server";
import { getCurrentUser } from "../users";
import { rateLimiter } from "../rateLimiter";
import { BROKERS, normalizeBalance, PAIR_CONFIGS } from "../lib/constants";
import { accountTypeValidator } from "../schema";

/**
 * Balance Bridge — the simple, callable-from-anywhere channel that keeps the
 * terminal's demo/live balances matched to the real broker account.
 *
 * Binary brokers (Pocket Option, Quotex, …) expose no public balance API, so
 * instead of polling a broker we let ANY client push the real balance:
 *
 *   - Web UI        → pushBalance mutation (signed-in session, source "web")
 *   - Mobile app /  → POST /balance-sync with { token, broker, accountType,
 *     any HTTP client   balance } — the token is per-user and rotatable.
 *
 * Every push stamps syncedAt/syncedFrom on the account row. Because Convex
 * queries are reactive subscriptions, all open terminals re-render with the
 * new balance the moment the row changes — no polling, no refresh.
 */

/** 192-bit hex token (48 chars). Defensive fallback if Web Crypto is absent. */
function randomToken(): string {
  try {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return Array.from({ length: 48 }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join("");
  }
}

/** Resolve + ensure the (user, broker, accountType) row, then patch the balance. */
async function applyBalance(
  ctx: MutationCtx,
  args: {
    userId: Id<"users">;
    broker: string;
    accountType: "demo" | "live";
    balance: number;
    source: string;
  },
) {
  const meta = BROKERS.find((b) => b.id === args.broker);
  if (!meta) throw new Error("Unknown broker");
  const normalized = normalizeBalance(args.balance);
  if (normalized < 0) throw new Error("Balance must be non-negative.");

  const now = Date.now();
  const account = await ctx.db
    .query("accounts")
    .withIndex("by_user_broker_type", (q) =>
      q
        .eq("userId", args.userId)
        .eq("broker", args.broker)
        .eq("accountType", args.accountType),
    )
    .first();

  if (!account) {
    const id = await ctx.db.insert("accounts", {
      userId: args.userId,
      broker: args.broker,
      brokerLabel: meta.label,
      accountType: args.accountType,
      balance: normalized,
      initialBalance: normalized,
      connected: true,
      updatedAt: now,
      syncedAt: now,
      syncedFrom: args.source,
    });
    return { ok: true, accountId: id, balance: normalized, syncedFrom: args.source };
  }

  await ctx.db.patch(account._id, {
    balance: normalized,
    // Preserve the original initialBalance — it is only set once when the
    // account row is first created. Overwriting it on every push would
    // corrupt the P&L calculation that compares current vs. initial.
    connected: true,
    updatedAt: now,
    syncedAt: now,
    syncedFrom: args.source,
  });
  return { ok: true, accountId: account._id, balance: normalized, syncedFrom: args.source };
}

/**
 * Push a balance from the signed-in web UI. Resolves the account by
 * (user, broker, accountType) — the same contract the REST bridge uses — so
 * web pushes and mobile pushes land on exactly the same ledger row.
 */
export const pushBalance = mutation({
  args: {
    broker: v.string(),
    accountType: accountTypeValidator,
    balance: v.number(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { broker, accountType, balance, source }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    return applyBalance(ctx, {
      userId: user._id,
      broker,
      accountType,
      balance,
      source: source ?? "web",
    });
  },
});

/**
 * Push a balance for an explicit user. Internal-only (underscore prefix):
 * reachable ONLY from the HTTP bridge (POST /balance-sync) after the
 * caller's bridge token has been verified — never from the client directly.
 */
export const _pushBalanceForUser = internalMutation({
  args: {
    userId: v.id("users"),
    broker: v.string(),
    accountType: accountTypeValidator,
    balance: v.number(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { userId, broker, accountType, balance, source }) => {
    // Real rate limit — 30 balance pushes per minute per user, so a runaway
    // overlay/mobile client cannot write the ledger in a tight loop.
    const rl = await rateLimiter.limit(ctx, "balanceSync", {
      key: userId,
      throws: true,
    });
    void rl;
    return applyBalance(ctx, {
      userId,
      broker,
      accountType,
      balance,
      source: source ?? "api",
    });
  },
});

/** Generate (or rotate) the user's bridge token. Returns the raw token ONCE. */
export const rotateBridgeToken = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const token = randomToken();
    await ctx.db.patch(user._id, { bridgeToken: token });
    return { ok: true, token };
  },
});

/** Whether the user has a bridge token set (pairing panel state). */
export const bridgeStatus = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return { hasToken: false };
    return { hasToken: !!user.bridgeToken };
  },
});

/**
 * Read the owner's bridge token so the terminal can display, copy and QR it
 * for pairing. Only ever returns the signed-in user's OWN token.
 */
export const getToken = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return { hasToken: false, token: null };
    return { hasToken: !!user.bridgeToken, token: user.bridgeToken ?? null };
  },
});

/**
 * O(1) token → user lookup used by the HTTP bridge. Internal-only
 * (underscore prefix): never call this from the client directly.
 */
export const _resolveBridgeToken = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!token) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("bridgeToken", (q) => q.eq("bridgeToken", token))
      .first();
    return user ? { userId: user._id } : null;
  },
});

/**
 * Overlay snapshot for a bridge-token caller — the exact payload the
 * Violentmonkey overlay userscript polls (GET /overlay-state). Internal-only
 * (underscore prefix): never call this from the client directly.
 *
 * Returns the user's ledger balances (optionally narrowed to one broker), the
 * latest AI signal, the current open trade, the recent routed broker tickets
 * and the terminal settings summary — everything the overlay renders on the
 * broker cabinet. Because Convex queries are reactive, every open terminal
 * already sees the same rows; this is the read-only mirror for the overlay.
 */
export const _overlayStateForUser = internalQuery({
  args: { userId: v.id("users"), broker: v.optional(v.string()) },
  handler: async (ctx, { userId, broker }) => {
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const visible = broker
      ? accounts.filter((a) => a.broker === broker)
      : accounts;

    const signal = await ctx.db
      .query("signals")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .first();

    const openTrade = await ctx.db
      .query("trades")
      .withIndex("by_user_status", (q) =>
        q.eq("userId", userId).eq("status", "open"),
      )
      .order("desc")
      .first();

    const recent = await ctx.db
      .query("tradeRoutes")
      .withIndex("by_user_routed", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);
    const routes = (broker ? recent.filter((r) => r.broker === broker) : recent).slice(
      0,
      5,
    );

    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();

    // Pending broker execution commands for the (optionally narrowed) broker
    // — the overlay's work queue. Oldest first so the overlay executes in
    // order (one trade at a time).
    const actions = broker
      ? await ctx.db
          .query("brokerActions")
          .withIndex("by_user_broker_status", (q) =>
            q.eq("userId", userId).eq("broker", broker),
          )
          .collect()
      : [];
    const pendingActions = actions
      .filter((a) => a.status === "pending" || a.status === "acknowledged")
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, 3)
      .map((a) => ({
        actionId: a._id,
        type: a.type,
        mode: a.mode ?? null,
        status: a.status,
        payload: a.payload,
        createdAt: a.createdAt,
        ackedAt: a.ackedAt ?? null,
      }));

    return {
      ok: true,
      now: Date.now(),
      accounts: visible.map((a) => ({
        broker: a.broker,
        brokerLabel: a.brokerLabel,
        accountType: a.accountType,
        balance: a.balance,
        connected: a.connected,
        syncedAt: a.syncedAt ?? null,
        syncedFrom: a.syncedFrom ?? null,
      })),
      signal: signal
        ? {
            direction: signal.direction,
            consensus: signal.consensus,
            agents: signal.agents.map((a) => ({
              name: a.name,
              vote: a.vote,
              confidence: a.confidence,
            })),
            at: signal.timestamp,
          }
        : null,
      openTrade: openTrade
        ? {
            direction: openTrade.direction,
            pair: openTrade.pair,
            amount: openTrade.amount,
            payoutPct: openTrade.payoutPct,
            confidence: openTrade.confidence,
            settleAt: openTrade.settleAt,
          }
        : null,
      routes: routes.map((r) => ({
        broker: r.broker,
        brokerLabel: r.brokerLabel,
        pair: r.pair,
        direction: r.direction,
        amount: r.amount,
        payoutPct: r.payoutPct,
        expirySeconds: r.expirySeconds,
        routedAt: r.routedAt,
        confirmedAt: r.confirmedAt ?? null,
      })),
      settings: settings
        ? {
            pair: settings.pair,
            timeframe: settings.timeframe,
            riskAmount: settings.riskAmount,
            minRiskAmount: 1, // fixed floor — configurable higher by user
            mode: settings.mode,
            running: settings.running,
            confidenceGate: settings.confidenceGate ?? null,
            confidenceGuideEnabled: settings.confidenceGuideEnabled ?? true,
            // Neural-network scan mode — dissemble is ALWAYS the default the
            // floating overlay arbitrates under when no doc exists yet.
            scanMode: settings.scanMode ?? "dissemble",
            feedMode: settings.feedMode,
            otcPairs: Object.keys(PAIR_CONFIGS),
            pairColors: Object.fromEntries(
              Object.entries(PAIR_CONFIGS).map(([k, v]) => [k, v.color]),
            ),
            // Win-Rate Booster — surfaced on the floating overlay so the
            // operator can see booster status without switching tabs.
            boosterEnabled: settings.boosterEnabled ?? true,
            boosterMinBand: settings.boosterMinBand ?? "medium",
          }
        : null,
      pendingActions,
    };
  },
});
