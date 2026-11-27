import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { sha256Hex } from "./lib/downloadPass";

/**
 * Launcher deep-link redeem — the public half of the desktop-app flow.
 *
 * Every successful desktop activation (POST /activate) mints a short-lived
 * one-time token. The generated launcher opens
 * `appUrl?launcher=<token>` and the app redeems it here:
 *
 *   - the token is matched by its sha-256 hash (never stored plaintext),
 *   - it must still be inside its 15-minute window,
 *   - it must not have been used before (single-use),
 *   - on success it is marked used, and the caller unlocks the gate so the
 *     desktop app steps straight into the same flow as the browser version:
 *     Landing page → Sign-in → Terminal.
 *
 * Nothing is mocked: the token is real, cryptographically random, bound to a
 * real activated download row, and consumed exactly once.
 */
export const redeemLauncherToken = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const clean = token.trim();
    if (clean.length < 16) {
      return { ok: false, reason: "invalid" as const };
    }
    const hash = await sha256Hex(clean);
    const row = await ctx.db
      .query("downloads")
      .withIndex("by_launcher_token", (q) => q.eq("launcherTokenHash", hash))
      .first();
    if (row === null) {
      return { ok: false, reason: "invalid" as const };
    }
    const now = Date.now();
    if (row.launcherTokenExpiresAt == null || row.launcherTokenExpiresAt < now) {
      return { ok: false, reason: "expired" as const };
    }
    if (row.launcherTokenUsedAt != null) {
      return { ok: false, reason: "used" as const };
    }
    // Single-use — consume it now.
    await ctx.db.patch(row._id, { launcherTokenUsedAt: now });
    return {
      ok: true,
      reason: "ok" as const,
      os: row.os,
    };
  },
});
