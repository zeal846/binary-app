/**
 * Headway Playwright Bridge — Convex actions (Node.js runtime).
 *
 * Forwards trade commands to the Headway bridge server which uses Playwright
 * to automate Headway's web trading platform with physical clicks (manual mode)
 * or non-physical clicks (auto mode).
 *
 * Architecture:
 *   Terminal (autoRoute ON) → brokerActions row (pending)
 *     → Headway Bridge action (HTTP POST to bridge server)
 *       → Bridge server (Playwright headless browser)
 *         → Headway web platform (hw.online)
 *           → Physical / non-physical DOM clicks → real execution
 *
 * The bridge only activates when the selected broker is "headway".
 * All other brokers continue via their existing integration paths.
 */
"use node";

import { v } from "convex/values";
import { action } from "../_generated/server";
import { internal } from "../_generated/api";

// Bridge server URL — runs with Playwright on a VPS.
const BRIDGE_URL =
  process.env.HEADWAY_BRIDGE_URL ?? "http://127.0.0.1:9878";

// Bridge server secret — shared key for authentication.
const BRIDGE_SECRET = process.env.HEADWAY_BRIDGE_SECRET ?? "";

/**
 * Forward a pending brokerAction to the Headway Playwright bridge server.
 */
export const forwardToBridge = action({
  args: {
    actionId: v.id("brokerActions"),
    stopLoss: v.optional(v.number()),
    takeProfit: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { actionId, stopLoss, takeProfit },
  ): Promise<{
    ok: boolean;
    orderId?: string;
    already?: string;
    error?: string;
  }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const int = internal as any;
    const userId = await ctx.runQuery(
      int.trading.headwayBridgeInternal._resolveUser,
    );
    if (!userId) throw new Error("Not authenticated");

    const row = await ctx.runQuery(
      int.trading.headwayBridgeInternal._getAction,
      { actionId, userId },
    );
    if (!row) throw new Error("Action not found or not owned by you");
    if (row.broker !== "headway")
      throw new Error("Action is not for Headway");
    if (row.status !== "pending")
      return { ok: true, already: row.status };

    // Acknowledge the action
    await ctx.runMutation(
      int.trading.headwayBridgeInternal._ackAction,
      { actionId, userId },
    );

    // Forward to the bridge server
    try {
      const payload = {
        actionId,
        type: row.type,
        direction: row.payload.direction,
        amount: row.payload.amount,
        symbol: "XAUUSD",
        expirySeconds: row.payload.expirySeconds,
        payoutPct: row.payload.payoutPct,
        pair: row.payload.pair,
        accountType: row.payload.accountType,
        mode: row.mode ?? "auto",
        stopLoss: stopLoss ?? undefined,
        takeProfit: takeProfit ?? undefined,
        timestamp: Date.now(),
      };

      const res = await fetch(`${BRIDGE_URL}/execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(BRIDGE_SECRET
            ? { "X-Bridge-Secret": BRIDGE_SECRET }
            : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "Bridge error");
        await ctx.runMutation(
          int.trading.headwayBridgeInternal._failAction,
          { actionId, userId, error: `Bridge ${res.status}: ${text}` },
        );
        return { ok: false, error: text };
      }

      const data = (await res.json()) as {
        ok: boolean;
        orderId?: string;
        error?: string;
      };
      if (!data.ok) {
        await ctx.runMutation(
          int.trading.headwayBridgeInternal._failAction,
          {
            actionId,
            userId,
            error: data.error ?? "Playwright execution failed",
          },
        );
        return { ok: false, error: data.error };
      }

      await ctx.runMutation(
        int.trading.headwayBridgeInternal._completeAction,
        { actionId, userId },
      );

      return { ok: true, orderId: data.orderId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.runMutation(
        int.trading.headwayBridgeInternal._failAction,
        { actionId, userId, error: msg },
      );
      return { ok: false, error: msg };
    }
  },
});

/**
 * Query the Headway bridge server health status.
 */
export const bridgeHealth = action({
  args: {},
  handler: async (): Promise<{
    connected: boolean;
    browserReady?: boolean;
    headwaySession?: string;
    uptime?: number;
    error?: string;
  }> => {
    try {
      const res = await fetch(`${BRIDGE_URL}/health`, {
        signal: AbortSignal.timeout(5_000),
        headers: BRIDGE_SECRET
          ? { "X-Bridge-Secret": BRIDGE_SECRET }
          : {},
      });
      if (!res.ok)
        return { connected: false, error: `HTTP ${res.status}` };
      const data = (await res.json()) as {
        ok: boolean;
        browserReady?: boolean;
        headwaySession?: string;
        uptime?: number;
      };
      return {
        connected: true,
        browserReady: data.browserReady ?? false,
        headwaySession: data.headwaySession ?? "unknown",
        uptime: data.uptime ?? 0,
      };
    } catch (err) {
      return {
        connected: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});

/**
 * Auto-setup: probe common bridge server ports to detect a running
 * Headway Playwright bridge server, then return the found URL + health.
 * Falls back to the configured BRIDGE_URL if no auto-discovery.
 */
const COMMON_PORTS = [9878, 9879, 9880, 9881, 9882, 8766, 3003, 3004];

export const autoSetup = action({
  args: {},
  handler: async (): Promise<{
    autoDetected: boolean;
    url: string;
    connected: boolean;
    browserReady?: boolean;
    headwaySession?: string;
    uptime?: number;
    error?: string;
  }> => {
    // 1. Try the configured URL first
    const configured = await probeBridge(BRIDGE_URL, BRIDGE_SECRET);
    if (configured.connected) {
      return { autoDetected: false, url: BRIDGE_URL, ...configured };
    }

    // 2. Probe common local ports
    for (const port of COMMON_PORTS) {
      const url = `http://127.0.0.1:${port}`;
      if (url === BRIDGE_URL) continue;
      const result = await probeBridge(url, BRIDGE_SECRET);
      if (result.connected) {
        return { autoDetected: true, url, ...result };
      }
    }

    // 3. Nothing found
    return {
      autoDetected: false,
      url: BRIDGE_URL,
      connected: false,
      error: configured.error ?? "No bridge server detected on common ports",
    };
  },
});

async function probeBridge(
  url: string,
  secret: string,
): Promise<{ connected: boolean; browserReady?: boolean; headwaySession?: string; uptime?: number; error?: string }> {
  try {
    const res = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(3_000),
      headers: secret ? { "X-Bridge-Secret": secret } : {},
    });
    if (!res.ok) return { connected: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as {
      ok: boolean;
      browserReady?: boolean;
      headwaySession?: string;
      uptime?: number;
    };
    return {
      connected: true,
      browserReady: data.browserReady ?? false,
      headwaySession: data.headwaySession ?? "unknown",
      uptime: data.uptime ?? 0,
    };
  } catch {
    return { connected: false, error: "Unreachable" };
  }
}
