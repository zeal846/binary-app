"use node";

import crypto from "node:crypto";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { api } from "./_generated/api";
import { BROKERS } from "./lib/constants";

/**
 * Binary brokers expose no public trading API, so the seamless link is:
 * 1. the sign-in is stored in an encrypted vault (AES-256-GCM, key from
 *    BROKER_ENC_KEY) so the terminal stays "attached" to the broker account,
 * 2. the broker's cabinet portal opens in a new tab so the user can complete
 *    any one-time verification (2FA, device trust) that only the broker can do.
 *
 * When BROKER_ENC_KEY is not configured the password is NOT stored at all —
 * the connection is recorded as pending with just the username.
 */
export const connect = action({
  args: {
    broker: v.string(),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
  },
  handler: async (ctx, { broker, username, password }) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) throw new Error("Not authenticated");

    const meta = BROKERS.find((b) => b.id === broker);
    if (!meta) throw new Error("Unknown broker");

    let payload: string | undefined;
    const key = process.env.BROKER_ENC_KEY;
    if (password && key) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        crypto.createHash("sha256").update(key).digest(),
        iv,
      );
      const enc = Buffer.concat([
        cipher.update(password, "utf8"),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      payload = `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
    }

    await ctx.runMutation(internal.brokers.storeConnection, {
      broker,
      username,
      payload,
    });

    return {
      ok: true,
      encrypted: !!payload,
      portalUrl: meta.portalUrl,
    };
  },
});

export const disconnect = action({
  args: { broker: v.string() },
  handler: async (ctx, { broker }) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) throw new Error("Not authenticated");
    await ctx.runMutation(internal.brokers.removeConnection, { broker });
    return { ok: true };
  },
});

/**
 * Verify a broker connection: decrypts the vault payload (when present) to
 * prove integrity and stamps lastCheckedAt. Binary brokers cannot be pinged
 * over an API, so this is the closest real health signal we have.
 */
export const healthCheck = action({
  args: { broker: v.string() },
  handler: async (ctx, { broker }) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) throw new Error("Not authenticated");

    const data = await ctx.runQuery(internal.brokers.getHealthData, { broker });
    const now = Date.now();
    let health = "unknown";
    let note = "Not connected";

    if (data && data.status === "connected") {
      const key = process.env.BROKER_ENC_KEY;
      if (data.payload && key) {
        try {
          const [ivB64, tagB64, ctB64] = data.payload.split(".");
          if (!ivB64 || !tagB64 || !ctB64) throw new Error("malformed");
          const decipher = crypto.createDecipheriv(
            "aes-256-gcm",
            crypto.createHash("sha256").update(key).digest(),
            Buffer.from(ivB64, "base64"),
          );
          decipher.setAuthTag(Buffer.from(tagB64, "base64"));
          Buffer.concat([
            decipher.update(Buffer.from(ctB64, "base64")),
            decipher.final(),
          ]);
          health = "healthy";
          note = "Vault verified";
        } catch {
          health = "stale";
          note = "Vault failed verification";
        }
      } else if (!data.payload) {
        health = "unknown";
        note = "No stored credentials (no BROKER_ENC_KEY set)";
      } else {
        health = "unknown";
        note = "BROKER_ENC_KEY missing on server";
      }
      if (data.connectedAt && now - data.connectedAt > 7 * 86_400_000) {
        health = health === "healthy" ? "stale" : health;
        note = health === "stale" ? "Reconnect to refresh sign-in" : note;
      }
    }

    await ctx.runMutation(internal.brokers.updateHealth, {
      broker,
      health,
      lastCheckedAt: now,
    });
    return { ok: true, health, note, checkedAt: now };
  },
});

/** Possible reachability states for a broker funding link. */
type LinkState = "ok" | "blocked" | "broken" | "error" | "unreachable";

/**
 * Reachability sweep over every broker's cabinet links (portal / deposit /
 * withdraw). Binary brokers can't be traded over an API, but their funding
 * pages can still be pinged. The UI uses these results to auto-fall-back to
 * the cabinet root whenever a deep funding link is broken, so the user always
 * lands on a working page.
 *
 * Classification:
 *  - < 400           → ok
 *  - 401 / 403       → blocked (login gate / bot protection — still usable)
 *  - 404 / 410       → broken (auto-fixed by falling back to the cabinet root)
 *  - other 4xx / 5xx → error
 *  - network timeout → unreachable
 */
export const validateLinks = action({
  args: {},
  handler: async (ctx) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) return [];

    const check = async (
      url: string,
    ): Promise<{ status: number | null; state: LinkState }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(url, {
          method: "GET",
          redirect: "follow",
          signal: controller.signal,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
          },
        });
        const s = res.status;
        if (s < 400) return { status: s, state: "ok" };
        if (s === 401 || s === 403) return { status: s, state: "blocked" };
        if (s === 404 || s === 410) return { status: s, state: "broken" };
        return { status: s, state: "error" };
      } catch {
        return { status: null, state: "unreachable" };
      } finally {
        clearTimeout(timer);
      }
    };

    const rows = await Promise.all(
      BROKERS.map(async (b) => {
        const portal = await check(b.portalUrl);
        const deposit = await check(b.depositUrl);
        const withdraw = await check(b.withdrawUrl);
        const usable = (s: LinkState) => s === "ok" || s === "blocked";
        return {
          id: b.id,
          label: b.label,
          portal: b.portalUrl,
          deposit: usable(deposit.state) ? b.depositUrl : b.portalUrl,
          withdraw: usable(withdraw.state) ? b.withdrawUrl : b.portalUrl,
          links: [
            { kind: "portal", url: b.portalUrl, ...portal },
            { kind: "deposit", url: b.depositUrl, ...deposit },
            { kind: "withdraw", url: b.withdrawUrl, ...withdraw },
          ],
          ranAt: Date.now(),
        };
      }),
    );

    return rows;
  },
});
