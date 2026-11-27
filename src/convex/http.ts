import { httpActionGeneric, httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { auth } from "./auth";
import { BrokerMismatchError } from "./trading/brokerActions";
import { BROKERS, normalizeBalance } from "./lib/constants";

/**
 * The overlay reports WHICH broker page it detected itself on (from the
 * hostname). Both /action-ack and /action-result hand it to the action
 * queue, which refuses to acknowledge or complete an action that belongs to
 * a DIFFERENT broker — hard per-broker isolation with one shared token.
 */
function brokerOf(body: Record<string, unknown>): string | undefined {
  return typeof body.broker === "string" && body.broker.length > 0
    ? body.broker
    : undefined;
}

/** 404 vs 400: an unknown action is 404, a broker mismatch is a 400. */
async function mapActionError(e: unknown): Promise<Response> {
  if (e instanceof Error && e.name === "BrokerMismatchError") {
    return withCors(
      json(
        {
          ok: false,
          error: e.message,
        },
        400,
      ),
    );
  }
  return withCors(json({ ok: false, error: "Action not found." }, 404));
}

const http = httpRouter();

auth.addHttpRoutes(http);

/**
 * CORS for the broker-side overlay userscript. The Violentmonkey overlay runs
 * on the BROKER's origin (pocketoption.com, qxbroker.io, …) and calls these
 * endpoints cross-origin, so every response carries
 * `Access-Control-Allow-Origin: *` and OPTIONS preflights are answered here.
 * Mobile/server clients are unaffected (no browser CORS applies there).
 */
const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Balance Bridge — POST /balance-sync
 *
 * The simple endpoint that BOTH web and mobile clients call to push the real
 * demo/live balance into the terminal. Binary brokers expose no public
 * balance API, so instead of polling a broker we accept the balance from any
 * trusted client:
 *
 *   POST /balance-sync
 *   Content-Type: application/json
 *   {
 *     "token": "<per-user bridge token>",
 *     "broker": "pocketoption",
 *     "accountType": "live",
 *     "balance": 1234.56
 *   }
 *
 * Response: { ok: true, broker, accountType, balance, syncedFrom: "mobile" }
 *
 * The token is generated in the terminal (Balance Bridge panel) and can be
 * rotated at any time. Because Convex queries are reactive, every open
 * terminal updates the moment this write lands — no polling, no refresh.
 */
http.route({
  path: "/balance-sync",
  method: "POST",
  handler: httpActionGeneric(async (ctx, request) => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return withCors(json({ ok: false, error: "Body must be valid JSON." }, 400));
    }
    const { token, broker, accountType, balance } = (body ?? {}) as Record<
      string,
      unknown
    >;

    // Token → user. This is the only auth the bridge needs; the token is
    // per-user, indexed for O(1) lookup, and rotatable from the UI.
    if (typeof token !== "string" || token.length < 8) {
      return withCors(
        json(
          {
            ok: false,
            error: "A valid bridge token is required — regenerate it in the terminal.",
          },
          401,
        ),
      );
    }
    const resolved = await ctx.runQuery(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token },
    );
    if (!resolved) {
      return withCors(
        json(
          {
            ok: false,
            error: "Unknown bridge token — regenerate it in the terminal.",
          },
          401,
        ),
      );
    }
    const userId = resolved.userId as Id<"users">;

    if (typeof broker !== "string" || !BROKERS.some((b) => b.id === broker)) {
      return withCors(json({ ok: false, error: "Unknown broker." }, 400));
    }
    if (accountType !== "demo" && accountType !== "live") {
      return withCors(
        json({ ok: false, error: 'accountType must be "demo" or "live".' }, 400),
      );
    }
    const normalized = normalizeBalance(
      typeof balance === "number" ? balance : Number(balance),
    );
    if (normalized < 0) {
      return withCors(
        json({ ok: false, error: "Balance must be non-negative." }, 400),
      );
    }

    const result = await ctx.runMutation(
      internal.trading.balanceBridge._pushBalanceForUser,
      {
        userId,
        broker,
        accountType,
        balance: normalized,
        source: "mobile",
      },
    );

    return withCors(
      json({
        ok: true,
        broker,
        accountType,
        balance: result.balance,
        syncedFrom: result.syncedFrom,
      }),
    );
  }),
});

/**
 * Overlay Bridge — GET /overlay-state
 *
 * The read-only snapshot the Violentmonkey overlay userscript polls while it
 * runs on the connected broker's cabinet. Authenticated with the same
 * per-user bridge token as /balance-sync:
 *
 *   GET /overlay-state?token=<token>[&broker=pocketoption]
 *
 * Returns the user's ledger balances for the broker (demo/live), the latest
 * AI signal + agent votes, the current open trade, the recent routed broker
 * tickets and the terminal settings summary — everything the overlay renders
 * next to the broker's own UI. CORS-enabled so the broker-origin script can
 * call it directly.
 */
http.route({
  path: "/overlay-state",
  method: "GET",
  handler: httpActionGeneric(async (ctx, request) => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    const url = new URL(request.url);
    const token = url.searchParams.get("token") ?? "";
    const broker = url.searchParams.get("broker") ?? undefined;

    if (token.length < 8) {
      return withCors(
        json(
          {
            ok: false,
            error: "A valid bridge token is required — regenerate it in the terminal.",
          },
          401,
        ),
      );
    }
    const resolved = await ctx.runQuery(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token },
    );
    if (!resolved) {
      return withCors(
        json(
          {
            ok: false,
            error: "Unknown bridge token — regenerate it in the terminal.",
          },
          401,
        ),
      );
    }
    if (broker !== undefined && !BROKERS.some((b) => b.id === broker)) {
      return withCors(json({ ok: false, error: "Unknown broker." }, 400));
    }

    const state = await ctx.runQuery(
      internal.trading.balanceBridge._overlayStateForUser,
      { userId: resolved.userId as Id<"users">, broker },
    );
    return withCors(json(state));
  }),
});

/**
 * Overlay Bridge — POST /action-ack
 *
 * The broker-side userscript ACKs a pending execution command the moment it
 * picks it up from /overlay-state, so the terminal can render
 * "acknowledged — executing in cabinet" in real time:
 *
 *   POST /action-ack
 *   { "token": "<bridge token>", "actionId": "brokerActions:..." }
 *
 * Response: { ok: true, status: "acknowledged" }
 */
http.route({
  path: "/action-ack",
  method: "POST",
  handler: httpActionGeneric(async (ctx, request) => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return withCors(json({ ok: false, error: "Body must be valid JSON." }, 400));
    }
    const { token, actionId } = (body ?? {}) as Record<string, unknown>;
    if (typeof token !== "string" || token.length < 8) {
      return withCors(
        json({ ok: false, error: "A valid bridge token is required." }, 401),
      );
    }
    const resolved = await ctx.runQuery(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token },
    );
    if (!resolved) {
      return withCors(json({ ok: false, error: "Unknown bridge token." }, 401));
    }
    if (typeof actionId !== "string" || actionId.length === 0) {
      return withCors(json({ ok: false, error: "Invalid actionId." }, 400));
    }
    // The actionId format is validated by Convex itself (v.id("brokerActions"))
    // inside _acknowledge — a malformed or unknown id throws, caught below as
    // 404 "Action not found". A caller whose claimed broker doesn't own the
    // action is rejected as 400 (Broker mismatch) BEFORE any status change.
    try {
      const res = await ctx.runMutation(internal.trading.brokerActions._acknowledge, {
        userId: resolved.userId as Id<"users">,
        actionId: actionId as Id<"brokerActions">,
        broker: brokerOf(body as Record<string, unknown>),
      });
      return withCors(
        json({ ok: true, status: res.already ?? "acknowledged", broker: res.broker }),
      );
    } catch (e) {
      return mapActionError(e);
    }
  }),
});

/**
 * Overlay Bridge — POST /action-result
 *
 * The broker-side userscript reports the OUTCOME of an execution command
 * after performing it on the real cabinet:
 *
 *   POST /action-result
 *   {
 *     "token": "<bridge token>",
 *     "actionId": "brokerActions:...",
 *     "ok": true,
 *     "error": "<reason when ok=false>",
 *     // Optional real evidence captured from the cabinet page:
 *     "accountType": "live",
 *     "balance": 1230.44
 *   }
 *
 * When the overlay also read the post-trade balance off the page, it is
 * pushed through the balance bridge (source "overlay") so the terminal
 * ledger re-anchors to the real broker value the moment the trade lands.
 */
http.route({
  path: "/action-result",
  method: "POST",
  handler: httpActionGeneric(async (ctx, request) => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return withCors(json({ ok: false, error: "Body must be valid JSON." }, 400));
    }
    const { token, actionId, ok, error, accountType, balance } = (body ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof token !== "string" || token.length < 8) {
      return withCors(
        json({ ok: false, error: "A valid bridge token is required." }, 401),
      );
    }
    const resolved = await ctx.runQuery(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token },
    );
    if (!resolved) {
      return withCors(json({ ok: false, error: "Unknown bridge token." }, 401));
    }
    if (typeof actionId !== "string" || actionId.length === 0) {
      return withCors(json({ ok: false, error: "Invalid actionId." }, 400));
    }
    // Same as /action-ack: Convex's own v.id("brokerActions") validator does
    // the real format check inside _complete — malformed ids throw and are
    // caught below as 404 "Action not found". A caller whose claimed broker
    // doesn't own the action is rejected as 400 BEFORE anything is completed
    // and BEFORE any balance can move.
    let completed: { ok: boolean; already?: "done" | "failed"; broker: string };
    try {
      completed = await ctx.runMutation(
        internal.trading.brokerActions._complete,
        {
          userId: resolved.userId as Id<"users">,
          actionId: actionId as Id<"brokerActions">,
          ok: ok === true,
          error: typeof error === "string" ? error.slice(0, 300) : undefined,
          broker: brokerOf(body as Record<string, unknown>),
        },
      );
    } catch (e) {
      return mapActionError(e);
    }

    // Re-anchor the ledger to the real value the overlay read off the cabinet
    // (only when the execution actually succeeded and a balance was captured).
    // The broker is ALWAYS the action row's OWN broker (returned by _complete)
    // — never a value from the request body — so a post-trade balance can
    // only ever land on the exact (user, broker, demo/live) ledger row the
    // trade belongs to. No cross-broker mixing, ever.
    let synced: { balance: number; syncedFrom: string; broker: string } | null =
      null;
    if (
      ok === true &&
      (accountType === "demo" || accountType === "live") &&
      typeof balance === "number" &&
      Number.isFinite(balance) &&
      balance >= 0
    ) {
      try {
        const res = await ctx.runMutation(
          internal.trading.balanceBridge._pushBalanceForUser,
          {
            userId: resolved.userId as Id<"users">,
            broker: completed.broker,
            accountType,
            balance: normalizeBalance(balance),
            source: "overlay",
          },
        );
        synced = { balance: res.balance, syncedFrom: res.syncedFrom, broker: completed.broker };
      } catch {
        synced = null;
      }
    }

    return withCors(
      json({
        ok: true,
        status: ok === true ? "done" : "failed",
        broker: completed.broker,
        synced,
      }),
    );
  }),
});

/**
 * Desktop activation — POST /activate
 *
 * Called by the generated desktop launchers (Linux/macOS/Windows) and the
 * CLI right before they open the app:
 *
 *   POST /activate
 *   { "os": "linux" | "macos" | "windows", "password": "<operator-provided key>" }
 *
 * Response (200): {
 *   ok: true,
 *   activated: true,
 *   already: boolean,          // false on first activation, true on re-runs
 *   launcherToken: string      // one-time deep-link token (15-min, hashed at rest)
 * }
 * Response (401): { ok: false, error: "Invalid activation password for this platform." }
 *
 * The password never crosses this endpoint in plaintext storage — the
 * backend decrypts its AES-256-GCM records and constant-time matches. The
 * key itself is only ever emailed to the terminal operator. Unused keys
 * auto-expire after 72 hours (the response then reads the expiry error).
 */
http.route({
  path: "/activate",
  method: "POST",
  handler: httpActionGeneric(async (ctx, request) => {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return withCors(json({ ok: false, error: "Body must be valid JSON." }, 400));
    }
    const { os, password } = (body ?? {}) as Record<string, unknown>;
    if (typeof os !== "string" || typeof password !== "string") {
      return withCors(
        json({ ok: false, error: "os and password are required." }, 400),
      );
    }
    const res = await ctx.runMutation(internal.downloads._activate, { os, password });
    // First-time activation → notify the operator (email + the app's Telegram
    // channel) from an action — mutations cannot touch the network. A failing
    // notification never breaks the activation itself.
    if (res.ok && res.activated && !res.already && res.downloadId !== undefined) {
      try {
        await ctx.runAction(internal.downloads._notifyActivation, {
          downloadId: res.downloadId,
          os,
          activatedAt: Date.now(),
        });
      } catch {
        // best-effort — the activation row is the source of truth
      }
    }
    return withCors(json(res, res.ok ? 200 : 401));
  }),
});

export default http;
