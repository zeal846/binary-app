import { v } from "convex/values";
import { internal } from "../_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "../_generated/server";
import { getCurrentUser } from "../users";
import { directionValidator } from "../schema";
import { sendCodeEmail } from "../lib/email";
import { resolveReminderDelay } from "../lib/constants";

const MAX_ROUTES_PER_USER = 200;

/** Default delay before an unconfirmed routed ticket triggers an email reminder. */
export const UNCONFIRMED_REMINDER_MS = 30 * 60 * 1000;
const REMINDER_BATCH = 50;

/**
 * Persisted routed broker tickets — the trade-through leg.
 *
 * Brokers expose no public trading API, so every machine execution is handed
 * to the connected broker's cabinet as an exact order ticket. These rows keep
 * the paper trail: which broker received which ticket, when it was routed,
 * and when the operator confirmed it inside the cabinet. The client
 * throttles writes; the server caps rows per user (oldest dropped first).
 */
export const route = mutation({
  args: {
    broker: v.string(),
    brokerLabel: v.string(),
    pair: v.string(),
    direction: directionValidator,
    amount: v.number(),
    payoutPct: v.number(),
    expirySeconds: v.number(),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    if (args.amount < 1) throw new Error("Minimum risk is $1.");
    if (args.amount > 1_000_000) throw new Error("Amount out of range.");

    const routedAt = Date.now();
    await ctx.db.insert("tradeRoutes", {
      userId: user._id,
      ...args,
      routedAt,
    });

    // Cap history per user: drop the oldest rows beyond the limit.
    const all = await ctx.db
      .query("tradeRoutes")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(MAX_ROUTES_PER_USER + 50);
    if (all.length > MAX_ROUTES_PER_USER) {
      for (const row of all.slice(MAX_ROUTES_PER_USER)) {
        await ctx.db.delete(row._id);
      }
    }
    return { ok: true, routedAt };
  },
});

/** Mark a routed ticket as confirmed inside the broker's cabinet. */
export const confirm = mutation({
  args: { routeId: v.id("tradeRoutes") },
  handler: async (ctx, { routeId }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const row = await ctx.db.get(routeId);
    if (!row || row.userId !== user._id) throw new Error("Route not found");
    await ctx.db.patch(routeId, { confirmedAt: Date.now() });
    return { ok: true };
  },
});

/** Recent routed tickets, newest first (per user). */
export const list = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("tradeRoutes")
      .withIndex("by_user_routed", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(limit ?? 20);
  },
});

/**
 * Route-audit aggregates — routed vs confirmed per broker, across the user's
 * full history. Drives the analytics audit card's confirmation rates.
 */
/**
 * Per-route reminder timeline for the audit card — which routed tickets have
 * been reminded, when, and whether the email was actually delivered. Joined
 * back to the caller's routes via the routeId stamped on the mailbox row.
 */
export const reminderLog = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const routes = await ctx.db
      .query("tradeRoutes")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const owned = new Set(routes.map((r) => r._id));
    const rows = await ctx.db.query("operatorMailbox").collect();
    return rows
      .filter(
        (r) =>
          r.kind === "route-reminder" &&
          r.routeId != null &&
          owned.has(r.routeId),
      )
      .map((r) => ({
        routeId: r.routeId as `tradeRoutes:${string}`,
        at: r.createdAt,
        delivered: r.delivered,
      }))
      .sort((a, b) => b.at - a.at);
  },
});

export const stats = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query("tradeRoutes")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const byBroker = new Map<string, { brokerLabel: string; routed: number; confirmed: number }>();
    for (const r of rows) {
      const g = byBroker.get(r.broker) ?? {
        brokerLabel: r.brokerLabel,
        routed: 0,
        confirmed: 0,
      };
      g.routed += 1;
      if (r.confirmedAt != null) g.confirmed += 1;
      byBroker.set(r.broker, g);
    }
    return [...byBroker.entries()]
      .map(([broker, g]) => ({ broker, ...g }))
      .sort((a, b) => b.routed - a.routed);
  },
});

// ---------------------------------------------------------------------------
// Unconfirmed-reminder pipeline (cron every 5 min → internal action)
// ---------------------------------------------------------------------------

/**
 * Reminder candidates: every routed ticket that is still unconfirmed and has
 * never been reminded (oldest first). Due-ness is decided per route in the
 * action, because the delay is configurable per broker — a 5-minute-override
 * route may be due long before a 24-hour-override one.
 */
export const listUnremindedRoutes = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("tradeRoutes")
      .withIndex("by_routed_at")
      .order("asc")
      .take(REMINDER_BATCH * 4);
    return rows
      .filter((r) => r.confirmedAt == null && r.remindedAt == null)
      .slice(0, REMINDER_BATCH);
  },
});

/** Owner lookup for a route — the reminder goes to the trader who routed it. */
export const ownerEmail = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    return user?.email ? { email: user.email } : null;
  },
});

/**
 * Record a reminder in the outbound mail log and stamp remindedAt — the
 * idempotency guard that stops the cron from re-reminding every 5 minutes.
 * The mailbox row carries routeId so the audit card can render the timeline.
 */
export const recordReminder = internalMutation({
  args: {
    routeId: v.id("tradeRoutes"),
    to: v.string(),
    body: v.string(),
    delivered: v.boolean(),
    at: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.routeId);
    if (!row || row.remindedAt != null) return { ok: false };
    await ctx.db.insert("operatorMailbox", {
      to: args.to,
      kind: "route-reminder",
      subject: "Unconfirmed routed trade ticket",
      body: args.body,
      createdAt: args.at,
      delivered: args.delivered,
      routeId: args.routeId,
    });
    await ctx.db.patch(args.routeId, { remindedAt: args.at });
    return { ok: true };
  },
});

/**
 * The per-owner reminder delay for a route: the user's settings carry a
 * global default and a per-broker override map. Resolved per route in the
 * action so each broker can be configured independently.
 */
export const ownerReminderDelay = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const settings = await ctx.db
      .query("settings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return {
      minutes: settings?.reminderDelayMinutes,
      byBroker: settings?.reminderDelayByBroker,
    };
  },
});

/**
 * The cron entry point (schedules.ts fires this every 5 minutes). Finds every
 * routed ticket that is still unconfirmed and has never been reminded, and
 * reminds the ones whose per-broker delay has elapsed — each broker's delay
 * comes from the route owner's settings (override map, else global default,
 * clamped 5–1440 minutes). Emails the exact ticket and logs the delivery in
 * the mailbox. Idempotent via remindedAt — a failure still records an
 * undelivered mailbox row so nothing is silently dropped, and the route is
 * never re-reminded until it is confirmed or routed again.
 */
export const remindUnconfirmed = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const candidates = await ctx.runQuery(
      internal.trading.tradeRoutes.listUnremindedRoutes,
      {},
    );
    // Per-owner delay cache — one settings lookup per user per cron run.
    const delayCache = new Map<
      string,
      { minutes?: number; byBroker?: Record<string, number> }
    >();
    let reminded = 0;
    for (const r of candidates) {
      let cfg = delayCache.get(String(r.userId));
      if (!cfg) {
        cfg =
          (await ctx.runQuery(internal.trading.tradeRoutes.ownerReminderDelay, {
            userId: r.userId,
          })) ?? {};
        delayCache.set(String(r.userId), cfg ?? {});
      }
      // Not yet due for THIS broker's configured delay — leave it on standby.
      const delayMs = resolveReminderDelay(r.broker, cfg?.minutes, cfg?.byBroker) * 60_000;
      if (now - r.routedAt < delayMs) continue;
      const owner = await ctx.runQuery(internal.trading.tradeRoutes.ownerEmail, {
        userId: r.userId,
      });
      const to = owner?.email;
      const body = `${r.brokerLabel} · ${r.direction} ${r.pair} · $${r.amount.toFixed(2)} · routed ${new Date(r.routedAt).toISOString()}`;
      if (!to) {
        // No reachable email — record the reminder anyway so it isn't retried
        // forever by the cron.
        await ctx.runMutation(internal.trading.tradeRoutes.recordReminder, {
          routeId: r._id,
          to: String(r.userId),
          body,
          delivered: false,
          at: now,
        });
        reminded += 1;
        continue;
      }
      let delivered = false;
      try {
        await sendCodeEmail({
          to,
          code: body,
          appName: "Unconfirmed ticket reminder",
        });
        delivered = true;
      } catch {
        delivered = false; // recorded as undelivered — never silently dropped
      }
      await ctx.runMutation(internal.trading.tradeRoutes.recordReminder, {
        routeId: r._id,
        to,
        body,
        delivered,
        at: now,
      });
      reminded += 1;
    }
    return { reminded };
  },
});
