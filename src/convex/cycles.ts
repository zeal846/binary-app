import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { getCurrentUser } from "./users";
import { agentVoteValidator, voteValidator } from "./schema";

const MAX_CYCLES_PER_USER = 1000;

/**
 * Rows allowed above the cap before the oldest ones are trimmed. Trimming in
 * small batches (instead of after every insert past the cap) keeps the
 * amortized read cost at ~1 row per insert instead of re-scanning the whole
 * per-user history on EVERY record call.
 */
const TRIM_BATCH = 25;

/** Record one analysis cycle. The client throttles calls; the server caps rows. */
export const record = mutation({
  args: {
    at: v.number(),
    source: v.union(v.literal("heuristic"), v.literal("live")),
    direction: voteValidator,
    consensus: v.number(),
    threshold: v.number(),
    passed: v.boolean(),
    gateway: v.optional(v.string()),
    agents: v.array(agentVoteValidator),
    dissent: v.optional(v.number()),
    dissentHeld: v.optional(v.boolean()),
    volatility: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    await ctx.db.insert("signalCycles", {
      userId: user._id,
      ...args,
    });

    // Cap history per user using the cycleStats counter. The previous
    // implementation re-read up to 1,050 rows on EVERY insert — at the
    // client's 1/60s throttle that is ~1.5M row-reads per active terminal
    // per day, which alone exhausts a 30 MB/day DB-IO budget. With the
    // counter, a normal insert costs one tiny counter read + write, and the
    // oldest rows are dropped (bounded batch) only once the cap is exceeded.
    const stat = await ctx.db
      .query("cycleStats")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();

    let count: number;
    if (stat !== null) {
      count = stat.cycles + 1;
    } else {
      // First record for this user (or legacy row before the counter
      // existed) — count the existing history ONCE, then stay in sync.
      count = await ctx.db
        .query("signalCycles")
        .withIndex("by_user_time", (q) => q.eq("userId", user._id))
        .collect()
        .then((rows) => rows.length);
    }

    if (count > MAX_CYCLES_PER_USER + TRIM_BATCH) {
      // Delete the OLDEST (count - MAX) rows — one small indexed read.
      const excess = await ctx.db
        .query("signalCycles")
        .withIndex("by_user_time", (q) => q.eq("userId", user._id))
        .order("asc")
        .take(count - MAX_CYCLES_PER_USER);
      for (const row of excess) {
        await ctx.db.delete(row._id);
      }
      count -= excess.length;
    }

    if (stat !== null) {
      await ctx.db.patch(stat._id, { cycles: count });
    } else {
      await ctx.db.insert("cycleStats", { userId: user._id, cycles: count });
    }
    return { ok: true };
  },
});

/** Recent persisted cycles, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("signalCycles")
      .withIndex("by_user_time", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(200);
  },
});
