/**
 * Telegram Signal Ingestion — stores the latest parsed Telegram signal so the
 * terminal's recompute cycle can feed it into the TELEGRAM_NLP agent.
 *
 * This is the server-side bridge between the NLP parser (which runs wherever
 * the Telegram messages are received) and the terminal's agent consensus.
 *
 * Flow:
 *   1. External Telegram poller (browser extension, server, or Convex action)
 *      scrapes messages → parseTelegramSignal() → structured ParsedSignal
 *   2. ParsedSignal is POSTed to this mutation → stored in latestTelegramSignal
 *   3. Terminal recompute reads latestTelegramSignal → feeds to TELEGRAM_NLP
 *      agent → participates in ensemble/dissemble consensus + trade gate
 */

import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { getCurrentUser } from "./users";

/**
 * Store the latest parsed Telegram signal. Called by the Telegram poller
 * whenever a new signal is received. Overwrites the previous signal —
 * only the most recent actionable signal matters for the next trade.
 */
export const upsertLatest = internalMutation({
  args: {
    userId: v.id("users"),
    direction: v.union(v.literal("BUY"), v.literal("SELL"), v.literal("HOLD")),
    asset: v.optional(v.string()),
    timeframe: v.optional(v.string()),
    expirySeconds: v.optional(v.number()),
    confidence: v.number(),
    matches: v.array(v.string()),
    rawText: v.string(),
    parsedAt: v.number(),
    sourceChannel: v.optional(v.string()),
    sourceMessageId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Upsert into a singleton table keyed by userId — at most one row per user
    const existing = await ctx.db
      .query("telegramSignals")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();

    const data = {
      direction: args.direction,
      asset: args.asset ?? undefined,
      timeframe: args.timeframe ?? undefined,
      expirySeconds: args.expirySeconds ?? undefined,
      confidence: args.confidence,
      matches: args.matches,
      rawText: args.rawText,
      parsedAt: args.parsedAt,
      sourceChannel: args.sourceChannel ?? undefined,
      sourceMessageId: args.sourceMessageId ?? undefined,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, data);
    } else {
      await ctx.db.insert("telegramSignals", {
        userId: args.userId,
        ...data,
      });
    }
  },
});

/**
 * Clear the latest Telegram signal (e.g., after it has been consumed or
 * expired). Keeps the table clean.
 */
export const clear = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const existing = await ctx.db
      .query("telegramSignals")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (existing) await ctx.db.delete(existing._id);
  },
});

/**
 * Read the latest parsed Telegram signal for the terminal recompute cycle.
 * Returns null when no signal has been ingested yet.
 */
export const getLatest = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("telegramSignals")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (!row) return null;
    return {
      direction: row.direction,
      asset: row.asset ?? null,
      timeframe: row.timeframe ?? null,
      expirySeconds: row.expirySeconds ?? null,
      confidence: row.confidence,
      parsedAt: row.parsedAt,
      sourceChannel: row.sourceChannel ?? null,
    };
  },
});

/**
 * Public query — reads the latest parsed Telegram signal for the active user.
 * The terminal recompute cycle subscribes to this via useQuery().
 */
export const getLatestPublic = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    const row = await ctx.db
      .query("telegramSignals")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();
    if (!row) return null;
    return {
      direction: row.direction,
      asset: row.asset ?? null,
      timeframe: row.timeframe ?? null,
      expirySeconds: row.expirySeconds ?? null,
      confidence: row.confidence,
      parsedAt: row.parsedAt,
      sourceChannel: row.sourceChannel ?? null,
    };
  },
});

