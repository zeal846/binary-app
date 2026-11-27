import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { getCurrentUser } from "./users";
import { BROKERS } from "./lib/constants";

/** All broker connections for the signed-in user. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("brokerConnections")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
  },
});

/** Metadata for the connection dialog — per-broker portal link + status. */
export const catalog = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    const connections = user
      ? await ctx.db
          .query("brokerConnections")
          .withIndex("by_user", (q) => q.eq("userId", user._id))
          .collect()
      : [];
    const byBroker = new Map(connections.map((c) => [c.broker, c]));
    return BROKERS.map((b) => {
      const conn = byBroker.get(b.id);
      return {
        id: b.id,
        label: b.label,
        domain: b.domain,
        portalUrl: b.portalUrl,
        depositUrl: b.depositUrl,
        withdrawUrl: b.withdrawUrl,
        status: conn?.status ?? "disconnected",
        username: conn?.username ?? null,
        connectedAt: conn?.connectedAt ?? null,
        health: conn?.health ?? null,
        lastCheckedAt: conn?.lastCheckedAt ?? null,
      };
    });
  },
});

/**
 * Internal — vault payload + connection metadata for the health-check action.
 * Never exposed to the client directly.
 */
export const getHealthData = internalQuery({
  args: { broker: v.string() },
  handler: async (ctx, { broker }) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    const vault = await ctx.db
      .query("credentialVault")
      .withIndex("by_user_ref", (q) =>
        q.eq("userId", user._id).eq("ref", broker),
      )
      .first();
    const conn = await ctx.db
      .query("brokerConnections")
      .withIndex("by_user_broker", (q) =>
        q.eq("userId", user._id).eq("broker", broker),
      )
      .first();
    return {
      payload: vault?.payload ?? null,
      status: conn?.status ?? "disconnected",
      connectedAt: conn?.connectedAt ?? null,
    };
  },
});

/** Internal — persist the result of a health check. */
export const updateHealth = internalMutation({
  args: {
    broker: v.string(),
    health: v.string(),
    lastCheckedAt: v.number(),
  },
  handler: async (ctx, { broker, health, lastCheckedAt }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const conn = await ctx.db
      .query("brokerConnections")
      .withIndex("by_user_broker", (q) =>
        q.eq("userId", user._id).eq("broker", broker),
      )
      .first();
    if (conn) {
      await ctx.db.patch(conn._id, { health, lastCheckedAt, updatedAt: Date.now() });
    }
  },
});

/**
 * Internal — upsert a connection row and (when a payload was produced) a vault
 * row. Only ever called from the brokerConnect action, never from the client.
 */
export const storeConnection = internalMutation({
  args: {
    broker: v.string(),
    username: v.optional(v.string()),
    payload: v.optional(v.string()), // iv.tag.ciphertext, or omitted when no vault key
  },
  handler: async (ctx, { broker, username, payload }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const now = Date.now();
    const existing = await ctx.db
      .query("brokerConnections")
      .withIndex("by_user_broker", (q) =>
        q.eq("userId", user._id).eq("broker", broker),
      )
      .first();

    let vaultRef: Id<"credentialVault"> | undefined;
    if (payload) {
      const vault = await ctx.db.query("credentialVault")
        .withIndex("by_user_ref", (q) =>
          q.eq("userId", user._id).eq("ref", broker),
        )
        .first();
      if (vault) {
        await ctx.db.patch(vault._id, { payload, updatedAt: now });
        vaultRef = vault._id;
      } else {
        vaultRef = await ctx.db.insert("credentialVault", {
          userId: user._id,
          kind: "broker_password",
          ref: broker,
          payload,
          updatedAt: now,
        });
      }
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        status: "connected",
        username: username ?? existing.username,
        ...(vaultRef ? { vaultRef } : {}),
        connectedAt: existing.connectedAt ?? now,
        updatedAt: now,
      });
      return;
    }

    await ctx.db.insert("brokerConnections", {
      userId: user._id,
      broker,
      status: "connected",
      username,
      ...(vaultRef ? { vaultRef } : {}),
      connectedAt: now,
      updatedAt: now,
    });
  },
});

/** Internal — remove the vault row and mark the broker disconnected. */
export const removeConnection = internalMutation({
  args: { broker: v.string() },
  handler: async (ctx, { broker }) => {
    const user = await getCurrentUser(ctx);
    if (!user) throw new Error("Not authenticated");

    const vault = await ctx.db
      .query("credentialVault")
      .withIndex("by_user_ref", (q) =>
        q.eq("userId", user._id).eq("ref", broker),
      )
      .first();
    if (vault) await ctx.db.delete(vault._id);

    const conn = await ctx.db
      .query("brokerConnections")
      .withIndex("by_user_broker", (q) =>
        q.eq("userId", user._id).eq("broker", broker),
      )
      .first();
    if (conn) {
      await ctx.db.patch(conn._id, {
        status: "disconnected",
        vaultRef: undefined,
        updatedAt: Date.now(),
      });
    }
  },
});
