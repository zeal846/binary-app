/**
 * InstaForex EA Bridge — Convex actions (Node.js runtime).
 *
 * Forwards trade commands to the external bridge server and queries health.
 * The internal mutations live in eaBridgeInternal.ts (non-"use node" runtime).
 *
 * Architecture:
 *   Terminal (autoRoute ON) → brokerActions row (pending)
 *     → EA Bridge action (HTTP POST to bridge server)
 *       → Bridge server (TCP socket) → MQL5 Expert Advisor
 *         → InstaForex MT4/5 terminal → real execution
 *
 * The EA bridge only activates when the selected broker is "instaforex".
 * All other binary option brokers continue to use the Overlay Bridge
 * (Violentmonkey userscript) without any disruption.
 */
"use node";

import { v } from "convex/values";
import { action } from "../_generated/server";
import { internal } from "../_generated/api";

// Bridge server URL — runs alongside the MT4/5 terminal on a VPS (or on the
// operator's machine behind a tunnel). Convex functions run in the cloud, so
// a loopback default can never reach it: when the variable is unset the
// bridge reports "not configured" instead of dialling 127.0.0.1 in vain.
const BRIDGE_SERVER_URL = (process.env.INSTAFX_EA_BRIDGE_URL ?? "").replace(
  /\/+$/,
  "",
);

const BRIDGE_NOT_CONFIGURED =
  "INSTAFX_EA_BRIDGE_URL is not configured — set it to the public URL of the EA bridge server (e.g. https://ea.your-host.tld) in the Convex environment.";

// Bridge server secret — shared key for authentication.
const BRIDGE_SECRET = process.env.INSTAFX_EA_BRIDGE_SECRET ?? "";

/**
 * Forward a pending brokerAction to the InstaForex EA bridge server.
 */
export const forwardToBridge = action({
  args: {
    actionId: v.id("brokerActions"),
  },
  handler: async (ctx, { actionId }): Promise<{ ok: boolean; orderId?: number; already?: string; error?: string }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const int = internal as any;
    // Resolve the current user via an internal query (action ctx has no db)
    const userId = await ctx.runQuery(int.trading.eaBridgeInternal._resolveUser);
    if (!userId) throw new Error("Not authenticated");

    const row = await ctx.runQuery(
      int.trading.eaBridgeInternal._getAction,
      { actionId, userId },
    );
    if (!row) throw new Error("Action not found or not owned by you");
    if (row.broker !== "instaforex") throw new Error("Action is not for InstaForex");
    if (row.status !== "pending") return { ok: true, already: row.status };

    // Acknowledge the action
    await ctx.runMutation(int.trading.eaBridgeInternal._ackAction, {
      actionId,
      userId,
    });

    if (!BRIDGE_SERVER_URL) {
      await ctx.runMutation(int.trading.eaBridgeInternal._failAction, {
        actionId,
        userId,
        error: BRIDGE_NOT_CONFIGURED,
      });
      return { ok: false, error: BRIDGE_NOT_CONFIGURED };
    }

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
        timestamp: Date.now(),
      };

      const res = await fetch(`${BRIDGE_SERVER_URL}/execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(BRIDGE_SECRET ? { "X-Bridge-Secret": BRIDGE_SECRET } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "Bridge server error");
        await ctx.runMutation(int.trading.eaBridgeInternal._failAction, {
          actionId,
          userId,
          error: `Bridge server responded ${res.status}: ${text}`,
        });
        return { ok: false, error: text };
      }

      const data = (await res.json()) as { ok: boolean; orderId?: number; error?: string };
      if (!data.ok) {
        await ctx.runMutation(int.trading.eaBridgeInternal._failAction, {
          actionId,
          userId,
          error: data.error ?? "EA execution failed",
        });
        return { ok: false, error: data.error };
      }

      await ctx.runMutation(int.trading.eaBridgeInternal._completeAction, {
        actionId,
        userId,
      });

      return { ok: true, orderId: data.orderId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.runMutation(int.trading.eaBridgeInternal._failAction, {
        actionId,
        userId,
        error: msg,
      });
      return { ok: false, error: msg };
    }
  },
});

/**
 * Query the EA bridge server health status.
 */
export const bridgeHealth = action({
  args: {},
  handler: async (): Promise<{ connected: boolean; eaConnected?: boolean; mt45Terminal?: string; uptime?: number; error?: string }> => {
    if (!BRIDGE_SERVER_URL) {
      return { connected: false, error: BRIDGE_NOT_CONFIGURED };
    }
    try {
      const res = await fetch(`${BRIDGE_SERVER_URL}/health`, {
        signal: AbortSignal.timeout(5_000),
        headers: BRIDGE_SECRET ? { "X-Bridge-Secret": BRIDGE_SECRET } : {},
      });
      if (!res.ok) return { connected: false, error: `HTTP ${res.status}` };
      const data = (await res.json()) as {
        ok: boolean;
        eaConnected?: boolean;
        mt45Terminal?: string;
        uptime?: number;
      };
      return {
        connected: true,
        eaConnected: data.eaConnected ?? false,
        mt45Terminal: data.mt45Terminal ?? "unknown",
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
 * Auto-setup: probe the CONFIGURED bridge URL and return its health. There is
 * no loopback port sweep — these functions run in Convex's cloud, where
 * 127.0.0.1 is the worker itself, never the operator's terminal.
 */
export const autoSetup = action({
  args: {},
  handler: async (): Promise<{
    autoDetected: boolean;
    url: string;
    connected: boolean;
    eaConnected?: boolean;
    mt45Terminal?: string;
    uptime?: number;
    error?: string;
  }> => {
    // Only the configured URL is probed. The old loopback port sweep could
    // never succeed from a cloud function (127.0.0.1 is the Convex worker
    // itself), and it made a missing configuration look like a network flake.
    if (!BRIDGE_SERVER_URL) {
      return {
        autoDetected: false,
        url: "",
        connected: false,
        error: BRIDGE_NOT_CONFIGURED,
      };
    }
    const configured = await probeBridge(BRIDGE_SERVER_URL, BRIDGE_SECRET);
    return {
      autoDetected: false,
      url: BRIDGE_SERVER_URL,
      ...configured,
    };
  },
});

async function probeBridge(
  url: string,
  secret: string,
): Promise<{ connected: boolean; eaConnected?: boolean; mt45Terminal?: string; uptime?: number; error?: string }> {
  try {
    const res = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(3_000),
      headers: secret ? { "X-Bridge-Secret": secret } : {},
    });
    if (!res.ok) return { connected: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as {
      ok: boolean;
      eaConnected?: boolean;
      mt45Terminal?: string;
      uptime?: number;
    };
    return {
      connected: true,
      eaConnected: data.eaConnected ?? false,
      mt45Terminal: data.mt45Terminal ?? "unknown",
      uptime: data.uptime ?? 0,
    };
  } catch {
    return { connected: false, error: "Unreachable" };
  }
}
