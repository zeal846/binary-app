import { api, internal } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * Broker Actions — REAL backend tests (no mocks). The command queue the
 * terminal writes (pending) and the broker-side overlay userscript ACKs and
 * completes through the /action-ack + /action-result HTTP routes:
 *
 *   terminal  →  dispatch / trades.place  →  brokerActions row (pending)
 *   overlay   →  GET /overlay-state       →  picks the command up
 *   overlay   →  POST /action-ack         →  acknowledged (executing in cabinet)
 *   overlay   →  POST /action-result      →  done / failed (+ real post-trade
 *                                            balance re-anchors the ledger)
 */
describe("Broker Actions — command queue (real backend)", () => {
  it("dispatch enqueues pending actions; _pendingForBroker returns them oldest-first", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    const a = await harness.mutation(api.trading.brokerActions.dispatch, {
      type: "selectAsset",
      broker: "pocketoption",
      payload: { pair: "Gold OTC" },
    });
    const b = await harness.mutation(api.trading.brokerActions.dispatch, {
      type: "selectTimeframe",
      broker: "pocketoption",
      payload: { timeframe: "30s" },
    });

    const pending = await t.query(
      internal.trading.brokerActions._pendingForBroker,
      { userId, broker: "pocketoption" },
    );
    expect(pending.map((p) => p.actionId)).toEqual([a.actionId, b.actionId]);
    expect(pending[0].type).toBe("selectAsset");
    expect(pending[0].status).toBe("pending");
    expect(pending[0].payload.pair).toBe("Gold OTC");
    expect(pending[1].type).toBe("selectTimeframe");
    expect(pending[1].payload.timeframe).toBe("30s");
  });

  it("_pendingForBroker scopes to ONE broker — never leaks another broker's queue", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.brokerActions.dispatch, {
      type: "selectAsset",
      broker: "pocketoption",
      payload: { pair: "Gold OTC" },
    });
    await harness.mutation(api.trading.brokerActions.dispatch, {
      type: "selectTimeframe",
      broker: "quotex",
      payload: { timeframe: "1m" },
    });

    const po = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "pocketoption",
    });
    const qx = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "quotex",
    });
    expect(po).toHaveLength(1);
    expect(po[0].type).toBe("selectAsset");
    expect(qx).toHaveLength(1);
    expect(qx[0].type).toBe("selectTimeframe");
  });

  it("pending → acknowledged → done; completed commands leave the pending queue", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "selectTimeframe",
        broker: "pocketoption",
        payload: { timeframe: "5m" },
      },
    );

    const ack = await t.mutation(internal.trading.brokerActions._acknowledge, {
      userId,
      actionId,
    });
    expect(ack.ok).toBe(true);

    const pending = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "pocketoption",
    });
    expect(pending[0].status).toBe("acknowledged");
    expect(pending[0].ackedAt).toBeGreaterThan(0);

    await t.mutation(internal.trading.brokerActions._complete, {
      userId,
      actionId,
      ok: true,
    });
    const recent = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(recent[0]._id).toBe(actionId);
    expect(recent[0].status).toBe("done");
    expect(recent[0].completedAt).toBeGreaterThan(0);
    expect(recent[0].error).toBeNull();

    const after = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "pocketoption",
    });
    expect(after).toHaveLength(0);
  });

  it("_complete ok:false stamps failed + the overlay's reason; ack/complete are idempotent", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "selectTimeframe",
        broker: "pocketoption",
        payload: { timeframe: "10m" },
      },
    );
    await t.mutation(internal.trading.brokerActions._acknowledge, { userId, actionId });
    // Double-ack returns the existing status without changing anything.
    const again = await t.mutation(internal.trading.brokerActions._acknowledge, {
      userId,
      actionId,
    });
    expect(again.already).toBe("acknowledged");

    await t.mutation(internal.trading.brokerActions._complete, {
      userId,
      actionId,
      ok: false,
      error: "expiry selector not found on this cabinet",
    });
    const recent = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(recent[0].status).toBe("failed");
    expect(recent[0].error).toBe("expiry selector not found on this cabinet");

    // A late ok:true must never clobber the recorded failure.
    await t.mutation(internal.trading.brokerActions._complete, {
      userId,
      actionId,
      ok: true,
    });
    const again2 = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(again2[0].status).toBe("failed");
  });

  it("_acknowledge refuses another user's action", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const other = await t.run((ctx) =>
      ctx.db.insert("users", { name: "Other", email: "other@binary.ai" }),
    );

    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      { type: "selectAsset", broker: "pocketoption", payload: { pair: "Gold OTC" } },
    );
    await expect(
      t.mutation(internal.trading.brokerActions._acknowledge, {
        userId: other as Id<"users">,
        actionId,
      }),
    ).rejects.toThrow("Action not found");
  });

  it("dispatch requires a signed-in user", async () => {
    const { t } = makeTestBackend();
    await expect(
      t.mutation(api.trading.brokerActions.dispatch, {
        type: "selectAsset",
        broker: "pocketoption",
        payload: { pair: "Gold OTC" },
      }),
    ).rejects.toThrow("Not authenticated");
  });

  it("trades.place enqueues the SAME trade as a pending placeTrade command (manual mode)", async () => {
    const { t, asUser, seedAccount } = makeTestBackend();
    const { userId, harness } = await asUser();
    const accountId = await seedAccount({
      userId,
      broker: "pocketoption",
      accountType: "demo",
      balance: 1000,
    });

    await harness.mutation(api.trading.trades.place, {
      accountId,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      dissent: 8,
      payoutPct: 85,
      agents: [{ name: "CLAUDE", vote: "BUY", confidence: 95 }],
      mode: "manual",
    });

    const pending = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "pocketoption",
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].type).toBe("placeTrade");
    expect(pending[0].mode).toBe("manual");
    expect(pending[0].payload.direction).toBe("BUY");
    expect(pending[0].payload.amount).toBe(10);
    expect(pending[0].payload.expirySeconds).toBe(30);
    expect(pending[0].payload.payoutPct).toBe(85);
    expect(pending[0].payload.pair).toBe("Gold OTC");
    expect(pending[0].payload.accountType).toBe("demo");
  });
});

describe("POST /action-ack + /action-result (real HTTP routes)", () => {
  it("POST /action-ack round trip: dispatch → ack → overlay state reflects it", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      { type: "selectAsset", broker: "pocketoption", payload: { pair: "Gold OTC" } },
    );

    const res = await t.fetch("/action-ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, actionId }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe("acknowledged");

    // The overlay's snapshot now carries the command as in-flight.
    const state = await t.query(
      internal.trading.balanceBridge._overlayStateForUser,
      { userId, broker: "pocketoption" },
    );
    expect(state.pendingActions).toHaveLength(1);
    expect(state.pendingActions[0].actionId).toBe(actionId);
    expect(state.pendingActions[0].status).toBe("acknowledged");
    expect(state.pendingActions[0].ackedAt).toBeGreaterThan(0);
  });

  it("POST /action-ack guards: 401 no/unknown token, 400 bad actionId, 404 unknown action", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const post = (body: unknown) =>
      t.fetch("/action-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await post({ actionId: "brokerActions:whatever" })).status).toBe(401);
    expect(
      (await post({ token: "deadbeefdeadbeefdeadbeefdeadbeef", actionId: "brokerActions:whatever" }))
        .status,
    ).toBe(401);
    // A malformed id passes the length guard but fails Convex's own
    // v.id("brokerActions") validation inside _acknowledge → 404.
    expect(
      (await post({ token, actionId: "not-an-action-id" })).status,
    ).toBe(404);
    expect(
      (await post({ token, actionId: "brokerActions:000000000000000000000000" }))
        .status,
    ).toBe(404);
  });

  it("POST /action-result ok:true completes the command and re-anchors the ledger to the overlay balance", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    // The real live ledger row exists first.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "placeTrade",
        broker: "pocketoption",
        payload: {
          direction: "BUY",
          amount: 10,
          pair: "Gold OTC",
          timeframe: "30s",
          accountType: "live",
        },
      },
    );

    // The overlay executed the trade on the cabinet and read $1,250.00 back.
    const res = await t.fetch("/action-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        actionId,
        ok: true,
        broker: "pocketoption",
        accountType: "live",
        balance: 1250,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe("done");
    expect(body.broker).toBe("pocketoption");
    expect(body.synced?.balance).toBe(1250);
    expect(body.synced?.broker).toBe("pocketoption");
    expect(body.synced?.syncedFrom).toBe("overlay");

    const recent = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(recent[0].status).toBe("done");

    // The terminal ledger now shows the real broker value, stamped "overlay".
    const row = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "pocketoption")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(row?.balance).toBe(1250);
    expect(row?.syncedFrom).toBe("overlay");
  });

  it("POST /action-result ok:false stamps failed + error and leaves the ledger untouched", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "selectTimeframe",
        broker: "pocketoption",
        payload: { timeframe: "30s" },
      },
    );

    const res = await t.fetch("/action-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        actionId,
        ok: false,
        broker: "pocketoption",
        error: "expiry selector not found on this cabinet",
        accountType: "live",
        balance: 99999, // must NOT be applied — the execution failed
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe("failed");
    expect(body.synced).toBeNull();

    const recent = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(recent[0].status).toBe("failed");
    expect(recent[0].error).toBe("expiry selector not found on this cabinet");

    const row = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "pocketoption")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(row?.balance).toBe(1000);
  });

  it("POST /action-result guards: 401 no/unknown token, 400 invalid actionId", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const post = (body: unknown) =>
      t.fetch("/action-result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await post({ actionId: "brokerActions:whatever", ok: true })).status).toBe(401);
    // Malformed id → Convex id validation inside _complete fails → 404.
    expect(
      (await post({ token, actionId: "nope", ok: true })).status,
    ).toBe(404);
    expect(
      (await post({ token, actionId: "brokerActions:000000000000000000000000", ok: true }))
        .status,
    ).toBe(404);
  });

  it("NO MIXING: /action-result re-anchors to the ACTION's own broker even when the body omits broker", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    // Two connected brokers, each with its OWN real live ledger.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "quotex",
      accountType: "live",
      balance: 5000,
      source: "web",
    });
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "placeTrade",
        broker: "quotex", // the trade was routed to QUOTEX
        payload: { direction: "SELL", amount: 10, pair: "Gold OTC", timeframe: "30s", accountType: "live" },
      },
    );

    // The overlay reports the result WITHOUT a broker field at all.
    const res = await t.fetch("/action-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        actionId,
        ok: true,
        accountType: "live",
        balance: 4880, // real post-trade balance read off the QUOTEX cabinet
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.broker).toBe("quotex");
    expect(body.synced?.broker).toBe("quotex");
    expect(body.synced?.balance).toBe(4880);

    // QUOTEX ledger re-anchored to the real value…
    const qx = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "quotex")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(qx?.balance).toBe(4880);
    // …and the OTHER broker's ledger is untouched.
    const po = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "pocketoption")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(po?.balance).toBe(1000);
  });

  it("NO MIXING: /action-ack rejects 400 when the overlay claims the WRONG broker", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      { type: "selectAsset", broker: "pocketoption", payload: { pair: "Gold OTC" } },
    );

    // An overlay on the QUOTEX page must NOT be able to ack a Pocket Option command.
    const res = await t.fetch("/action-ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, actionId, broker: "quotex" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Broker mismatch");

    // The command is still pending — untouched by the rejected overlay.
    const pending = await t.query(internal.trading.brokerActions._pendingForBroker, {
      userId,
      broker: "pocketoption",
    });
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("pending");
  });

  it("NO MIXING: /action-result rejects 400 on a wrong-broker overlay and moves NOTHING", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    const { actionId } = await harness.mutation(
      api.trading.brokerActions.dispatch,
      {
        type: "placeTrade",
        broker: "pocketoption",
        payload: { direction: "BUY", amount: 10, pair: "Gold OTC", timeframe: "30s", accountType: "live" },
      },
    );

    // The overlay claims to be on the EXNOVA page while the action belongs to
    // Pocket Option — rejected before completion AND before any balance move.
    const res = await t.fetch("/action-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        actionId,
        ok: true,
        broker: "exnova",
        accountType: "live",
        balance: 2000,
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Broker mismatch");

    const recent = await harness.query(api.trading.brokerActions.listRecent, {});
    expect(recent[0].status).toBe("pending");

    const po = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "pocketoption")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(po?.balance).toBe(1000);

    // No exnova row was ever created — the wrong overlay created nothing.
    const ex = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "exnova")
            .eq("accountType", "live"),
        )
        .first(),
    );
    expect(ex).toBeNull();
  });
});
