import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { getCurrentUser } from "../users";
import { accountTypeValidator, directionValidator } from "../schema";

/**
 * Broker Actions — the Overlay Bridge command queue.
 *
 * Binary brokers expose no public trading API, so the only way to make the
 * broker's cabinet reflect what the terminal does is to have the broker-side
 * userscript (Violentmonkey) perform the real interaction on the cabinet page:
 *
 *   - The terminal routes an execution (manual/auto trade) or re-syncs its
 *     trading context (Gold OTC asset / timeframe) → a `brokerActions` row is
 *     written here with status `pending`.
 *   - The overlay polls GET /overlay-state, sees the pending action for its
 *     broker, ACKs it (POST /action-ack), executes it on the cabinet
 *     (physical clicks for manual trades, non-physical programmatic clicks
 *     for auto trades — including selecting Gold OTC + the timeframe), then
 *     reports the outcome (POST /action-result).
 *   - The terminal UI subscribes to `listRecent` and renders the live status:
 *     pending → acknowledged → done / failed. No mocks anywhere: the overlay
 *     either executed the click on the real page or reported why it could not.
 *
 * Actions are capped per user (oldest completed rows dropped) so the queue
 * stays a lightweight audit trail.
 */

const MAX_ACTIONS_PER_USER = 150;

export type BrokerActionType = "placeTrade" | "selectAsset" | "selectTimeframe";

/** Human label for the terminal's execution-status chips. */
export const ACTION_TYPE_LABEL: Record<BrokerActionType, string> = {
  placeTrade: "Place trade",
  selectAsset: "Select asset",
  selectTimeframe: "Select timeframe",
};

/**
 * Plain helper that inserts a pending broker action for a user — callable
 * from any mutation that shares the same ctx (e.g. `trades.place` inserts
 * the placeTrade command inside the SAME transaction that opens the trade,
 * so the broker leg is never lost even if the client dies).
 */
export async function insertBrokerAction(
  ctx: MutationCtx,
  args: {
    userId: string;
    broker: string;
    type: BrokerActionType;
    mode?: "auto" | "manual";
    payload: {
      direction?: "BUY" | "SELL";
      amount?: number;
      expirySeconds?: number;
      payoutPct?: number;
      pair?: string;
      timeframe?: string;
      accountType?: "demo" | "live";
    };
  },
) {
  const actionId = await ctx.db.insert("brokerActions", {
    userId: args.userId as Id<"users">,
    broker: args.broker,
    type: args.type,
    mode: args.mode,
    payload: args.payload,
    status: "pending",
    createdAt: Date.now(),
  });

  // Cap the audit trail: drop the oldest completed rows beyond the limit.
  const all = await ctx.db
    .query("brokerActions")
    .withIndex("by_user_created", (q) => q.eq("userId", args.userId as Id<"users">))
    .order("desc")
    .take(MAX_ACTIONS_PER_USER + 50);
  if (all.length > MAX_ACTIONS_PER_USER) {
    const dropped = all
      .filter((a) => a.status === "done" || a.status === "failed")
      .slice(MAX_ACTIONS_PER_USER);
    for (const row of dropped) {
      await ctx.db.delete(row._id);
    }
  }
  return actionId;
}

/**
 * Dispatch a broker context-sync command from the terminal UI — used when
 * the operator changes the timeframe (selectTimeframe) or selects a broker
 * (selectAsset → Gold OTC, the v1 pair). The overlay picks it up, performs
 * the matching selection on the cabinet and reports the result.
 */
export const dispatch = mutation({
  args: {
    type: v.union(
      v.literal("placeTrade"),
      v.literal("selectAsset"),
      v.literal("selectTimeframe"),
    ),
    broker: v.string(),
    payload: v.optional(
      v.object({
        direction: v.optional(directionValidator),
        amount: v.optional(v.number()),
        expirySeconds: v.optional(v.number()),
        payoutPct: v.optional(v.number()),
        pair: v.optional(v.string()),
        timeframe: v.optional(v.string()),
        accountType: v.optional(accountTypeValidator),
      }),
    ),
  },
  handler: async (ctx, { type, broker, payload }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    if (broker === "") throw new Error("Broker required");
    return {
      actionId: await insertBrokerAction(ctx, {
        userId: user._id,
        broker,
        type,
        payload: payload ?? {},
      }),
    };
  },
});

/** Thrown when an overlay claims a broker that does not own the action. */
export class BrokerMismatchError extends Error {
  readonly actionBroker: string;
  constructor(actionBroker: string) {
    super(`Broker mismatch: action belongs to ${actionBroker}`);
    this.name = "BrokerMismatchError";
    this.actionBroker = actionBroker;
  }
}

/**
 * Verify the caller's claimed broker against the row that owns the action.
 * A user can run overlays on several brokers with the SAME bridge token, so
 * every ack/complete must prove the overlay is on the broker page the action
 * was routed to — otherwise an overlay on broker B could acknowledge (and
 * mark done) an action destined for broker A, mixing the two layers.
 */
async function assertBrokerMatches(
  row: { broker: string },
  claimed: string | undefined,
) {
  if (claimed !== undefined && claimed !== row.broker) {
    throw new BrokerMismatchError(row.broker);
  }
}

/** Mark an action as acknowledged by the overlay (started executing). */
export const _acknowledge = internalMutation({
  args: {
    userId: v.id("users"),
    actionId: v.id("brokerActions"),
    // The broker the calling overlay detected from its page hostname. When
    // present it MUST match the action's own broker — hard isolation.
    broker: v.optional(v.string()),
  },
  handler: async (ctx, { userId, actionId, broker }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) throw new Error("Action not found");
    await assertBrokerMatches(row, broker);
    if (row.status !== "pending") return { ok: true, already: row.status, broker: row.broker };
    await ctx.db.patch(actionId, { status: "acknowledged", ackedAt: Date.now() });
    return { ok: true, broker: row.broker };
  },
});

/**
 * Complete an action: done (with the cabinet-side evidence the overlay
 * captured — e.g. the post-trade balance) or failed (with a reason). The
 * overlay reports through POST /action-result after token verification.
 *
 * Returns the row's OWN broker — the single source of truth the HTTP route
 * uses to re-anchor the post-trade balance, so a balance can never land on a
 * different broker's ledger even if the request body misclaims one.
 */
export const _complete = internalMutation({
  args: {
    userId: v.id("users"),
    actionId: v.id("brokerActions"),
    ok: v.boolean(),
    error: v.optional(v.string()),
    broker: v.optional(v.string()),
  },
  handler: async (ctx, { userId, actionId, ok, error, broker }) => {
    const row = await ctx.db.get(actionId);
    if (!row || row.userId !== userId) throw new Error("Action not found");
    await assertBrokerMatches(row, broker);
    if (row.status === "done" || row.status === "failed") {
      return { ok: true, already: row.status, broker: row.broker };
    }
    await ctx.db.patch(actionId, {
      status: ok ? "done" : "failed",
      error: ok ? undefined : (error ?? "Unknown overlay error"),
      completedAt: Date.now(),
    });
    return { ok: true, broker: row.broker };
  },
});

/** Pending / acknowledged actions for one broker — what the overlay polls. */
export const _pendingForBroker = internalQuery({
  args: { userId: v.id("users"), broker: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { userId, broker, limit }) => {
    const rows = await ctx.db
      .query("brokerActions")
      .withIndex("by_user_broker_status", (q) =>
        q.eq("userId", userId).eq("broker", broker),
      )
      .order("asc")
      .collect();
    return rows
      .filter((r) => r.status === "pending" || r.status === "acknowledged")
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit ?? 3)
      .map((r) => ({
        actionId: r._id,
        type: r.type,
        mode: r.mode ?? null,
        status: r.status,
        payload: r.payload,
        createdAt: r.createdAt,
        ackedAt: r.ackedAt ?? null,
      }));
  },
});

/** The terminal's recent broker actions, newest first (execution status UI). */
export const listRecent = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query("brokerActions")
      .withIndex("by_user_created", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(limit ?? 15);
    return rows.map((r) => ({
      _id: r._id,
      broker: r.broker,
      type: r.type,
      mode: r.mode ?? null,
      payload: r.payload,
      status: r.status,
      error: r.error ?? null,
      createdAt: r.createdAt,
      ackedAt: r.ackedAt ?? null,
      completedAt: r.completedAt ?? null,
    }));
  },
});
