/**
 * Headway Playwright Bridge — Internal queries and mutations.
 *
 * Runs in the Convex runtime (NOT "use node") so internalQuery and
 * internalMutation work correctly. Used by headwayBridge.ts actions.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { getCurrentUser } from "../users";

// -----------------------------------------------------------------------
// Internal queries
// -----------------------------------------------------------------------

export const _resolveUser = internalQuery({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    return user?._id ?? null;
  },
});

export const _getAction = internalQuery({
  args: {
    actionId: v.id("brokerActions"),
    userId: v.id("users"),
  },
  handler: async (ctx, { actionId, userId }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) return null;
    return row;
  },
});

// -----------------------------------------------------------------------
// Internal mutations
// -----------------------------------------------------------------------

export const _ackAction = internalMutation({
  args: {
    actionId: v.id("brokerActions"),
    userId: v.id("users"),
  },
  handler: async (ctx, { actionId, userId }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) return;
    if (row.status === "pending") {
      await ctx.db.patch(actionId, {
        status: "acknowledged",
        ackedAt: Date.now(),
      });
    }
  },
});

export const _completeAction = internalMutation({
  args: {
    actionId: v.id("brokerActions"),
    userId: v.id("users"),
  },
  handler: async (ctx, { actionId, userId }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) return;
    if (row.status !== "done" && row.status !== "failed") {
      await ctx.db.patch(actionId, {
        status: "done",
        completedAt: Date.now(),
      });
    }
  },
});

export const _failAction = internalMutation({
  args: {
    actionId: v.id("brokerActions"),
    userId: v.id("users"),
    error: v.string(),
  },
  handler: async (ctx, { actionId, userId, error }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) return;
    if (row.status !== "done" && row.status !== "failed") {
      await ctx.db.patch(actionId, {
        status: "failed",
        error,
        completedAt: Date.now(),
      });
    }
  },
});

/**
 * Receive a balance update from the Headway bridge server / Playwright.
 */
export const _updateAccountBalance = internalMutation({
  args: {
    userId: v.id("users"),
    broker: v.string(),
    accountType: v.union(v.literal("demo"), v.literal("live")),
    balance: v.number(),
    equity: v.optional(v.number()),
    openPositions: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db
      .query("accounts")
      .withIndex("by_user_broker_type", (q) =>
        q
          .eq("userId", args.userId)
          .eq("broker", args.broker)
          .eq("accountType", args.accountType),
      )
      .first();

    if (account) {
      await ctx.db.patch(account._id, {
        balance: args.balance,
        connected: true,
        syncedAt: Date.now(),
        syncedFrom: "headway-bridge",
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("accounts", {
        userId: args.userId,
        broker: args.broker,
        brokerLabel: "HEADWAY",
        accountType: args.accountType,
        balance: args.balance,
        initialBalance: args.balance,
        connected: true,
        updatedAt: Date.now(),
        syncedAt: Date.now(),
        syncedFrom: "headway-bridge",
      });
    }
  },
});
