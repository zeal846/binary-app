import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

/**
 * Internal cache helpers for the Cartesia narration track (see
 * `narration.ts`). Convex actions cannot touch the database directly, so the
 * cache reads/writes go through these internal functions — the same pattern
 * the rest of the project uses (e.g. `sendPasscode.ts` → internal mutations).
 */

/** Cache hit — the exact (key, scriptHash) row, or null. */
export const getCached = internalQuery({
  args: { key: v.string(), scriptHash: v.string() },
  handler: async (ctx, { key, scriptHash }) => {
    return await ctx.db
      .query("narrationCache")
      .withIndex("by_key_hash", (q) =>
        q.eq("key", key).eq("scriptHash", scriptHash),
      )
      .first();
  },
});

/** Most recent cache row for a key — used for the regeneration cooldown. */
export const getLatest = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    return await ctx.db
      .query("narrationCache")
      .withIndex("by_key_hash", (q) => q.eq("key", key))
      .order("desc")
      .first();
  },
});

/**
 * Replace every cached version of a key with the freshly synthesized track:
 * deletes the old rows + their storage files, then inserts the new one.
 */
export const replace = internalMutation({
  args: {
    key: v.string(),
    scriptHash: v.string(),
    voiceId: v.string(),
    storageId: v.id("_storage"),
    steps: v.array(v.object({ start: v.number(), end: v.number() })),
  },
  handler: async (ctx, { key, scriptHash, voiceId, storageId, steps }) => {
    const old = await ctx.db
      .query("narrationCache")
      .withIndex("by_key_hash", (q) => q.eq("key", key))
      .collect();
    for (const row of old) {
      await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    await ctx.db.insert("narrationCache", {
      key,
      scriptHash,
      voiceId,
      storageId,
      steps,
      updatedAt: Date.now(),
    });
  },
});
