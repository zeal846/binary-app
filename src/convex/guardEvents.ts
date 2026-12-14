import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { getCurrentUser } from "./users";
import { directionValidator } from "./schema";

const MAX_GUARD_EVENTS_PER_USER = 300;

/**
 * Persisted guard holds — would-be auto trades the machine kept on standby,
 * tagged with WHY (payout guard or dissent guard) and the board dissent at
 * the hold. The client throttles writes; the server caps rows per user.
 */
export const record = mutation({
  args: {
    at: v.number(),
    direction: directionValidator,
    consensus: v.number(),
    payout: v.number(),
    minPayout: v.number(),
    reason: v.union(
      v.literal("payout"),
      v.literal("dissent"),
      v.literal("spike"),
      v.literal("booster"),
      v.literal("band"),
    ),
    dissent: v.number(),
    volatility: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    await ctx.db.insert("guardEvents", {
      userId: user._id,
      ...args,
    });

    // Cap history per user: drop the oldest rows beyond the limit.
    const all = await ctx.db
      .query("guardEvents")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(MAX_GUARD_EVENTS_PER_USER + 50);
    if (all.length > MAX_GUARD_EVENTS_PER_USER) {
      for (const row of all.slice(MAX_GUARD_EVENTS_PER_USER)) {
        await ctx.db.delete(row._id);
      }
    }
    return { ok: true };
  },
});

/** Recent persisted guard holds, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("guardEvents")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(100);
  },
});
