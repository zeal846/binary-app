import { api, internal } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL Balance Bridge tests — run against an actual in-memory Convex backend
 * (real schema, real indexes, real function modules). No mocks: these call
 * the genuine mutations/queries/actions, including the /balance-sync HTTP
 * route that web and mobile clients push balances through.
 */
describe("Balance Bridge (real backend)", () => {
  it("pushBalance creates the (user, broker, demo/live) ledger row and stamps sync meta", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    const res = await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1234.56,
      source: "web",
    });

    expect(res.ok).toBe(true);
    expect(res.balance).toBe(1234.56);
    expect(res.syncedFrom).toBe("web");

    const row = await t.run((ctx) => ctx.db.get(res.accountId));
    expect(row?.userId).toBe(userId);
    expect(row?.broker).toBe("pocketoption");
    expect(row?.accountType).toBe("live");
    expect(row?.balance).toBe(1234.56);
    expect(row?.initialBalance).toBe(1234.56);
    expect(row?.connected).toBe(true);
    expect(row?.syncedAt).toBeGreaterThan(0);
    expect(row?.syncedFrom).toBe("web");
  });

  it("pushBalance re-prices the SAME row on repeat pushes (no duplicates)", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: 5000,
      source: "web",
    });
    const res = await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: 4800,
      source: "mobile",
    });

    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user_broker_type", (q) =>
          q
            .eq("userId", userId)
            .eq("broker", "pocketoption")
            .eq("accountType", "demo"),
        )
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].balance).toBe(4800);
    expect(rows[0].syncedFrom).toBe("mobile");
    expect(res.syncedFrom).toBe("mobile");
  });

  it("pushBalance rejects unknown brokers and normalizes non-positive balances", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await expect(
      harness.mutation(api.trading.balanceBridge.pushBalance, {
        broker: "not-a-broker",
        accountType: "live",
        balance: 100,
      }),
    ).rejects.toThrow("Unknown broker");

    // Zero is a legitimate ledger state (an emptied account) — stored as-is.
    const zero = await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 0,
    });
    expect(zero.ok).toBe(true);
    expect(zero.balance).toBe(0);

    // Negatives normalize to the same honest zero instead of corrupting the
    // ledger (real broker balances are non-negative by definition).
    const neg = await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: -25,
    });
    expect(neg.ok).toBe(true);
    expect(neg.balance).toBe(0);
  });

  it("pushBalance requires a signed-in user", async () => {
    const { t } = makeTestBackend();
    await expect(
      t.mutation(api.trading.balanceBridge.pushBalance, {
        broker: "pocketoption",
        accountType: "live",
        balance: 100,
      }),
    ).rejects.toThrow("Not authenticated");
  });

  it("rotateBridgeToken issues a token; getToken + bridgeStatus read it back", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    const before = await harness.query(api.trading.balanceBridge.bridgeStatus);
    expect(before.hasToken).toBe(false);

    const rotated = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    expect(rotated.ok).toBe(true);
    expect(rotated.token).toMatch(/^[0-9a-f]{48}$/);

    const tokenInfo = await harness.query(api.trading.balanceBridge.getToken);
    expect(tokenInfo.hasToken).toBe(true);
    expect(tokenInfo.token).toBe(rotated.token);

    const status = await harness.query(api.trading.balanceBridge.bridgeStatus);
    expect(status.hasToken).toBe(true);
  });

  it("rotate kills the old token: _resolveBridgeToken only resolves the newest", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();

    const first = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const second = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );

    const oldResolved = await t.query(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token: first.token },
    );
    const newResolved = await t.query(
      internal.trading.balanceBridge._resolveBridgeToken,
      { token: second.token },
    );
    expect(oldResolved).toBeNull();
    expect(newResolved).not.toBeNull();
  });

  it("_resolveBridgeToken is null for unknown/garbage tokens", async () => {
    const { t } = makeTestBackend();
    const res = await t.query(internal.trading.balanceBridge._resolveBridgeToken, {
      token: "deadbeefdeadbeefdeadbeef",
    });
    expect(res).toBeNull();
  });

  it("_pushBalanceForUser is the exact internal path the HTTP route uses", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId } = await asUser();

    const res = await t.mutation(
      internal.trading.balanceBridge._pushBalanceForUser,
      {
        userId,
        broker: "quotex",
        accountType: "demo",
        balance: 777,
        source: "mobile",
      },
    );
    expect(res.balance).toBe(777);
    expect(res.syncedFrom).toBe("mobile");
  });

  it("POST /balance-sync: full HTTP round-trip lands the balance on the ledger", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );

    const res = await t.fetch("/balance-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        broker: "pocketoption",
        accountType: "live",
        balance: 2500,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.balance).toBe(2500);
    expect(body.syncedFrom).toBe("mobile");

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
    expect(row?.balance).toBe(2500);
  });

  it("POST /balance-sync: 401 without a valid token, 400 on a bad broker", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );

    const noToken = await t.fetch("/balance-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        broker: "pocketoption",
        accountType: "live",
        balance: 100,
      }),
    });
    expect(noToken.status).toBe(401);

    // Valid token but unknown broker → 400 (token check happens first).
    const badBroker = await t.fetch("/balance-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        broker: "nope",
        accountType: "live",
        balance: 100,
      }),
    });
    expect(badBroker.status).toBe(400);
  });

  it("POST /balance-sync: garbage body returns 400", async () => {
    const { t } = makeTestBackend();
    const res = await t.fetch("/balance-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
  });

  it("unauthenticated getToken returns hasToken: false", async () => {
    const { t } = makeTestBackend();
    const info = await t.query(api.trading.balanceBridge.getToken);
    expect(info.hasToken).toBe(false);
    expect(info.token).toBeNull();
  });

  it("PER-BROKER ISOLATION: pushing one broker's balance never touches another broker's rows", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    // Each connected broker gets its OWN independent demo/live ledger rows.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: 5000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "quotex",
      accountType: "demo",
      balance: 7777,
      source: "web",
    });

    // Re-price ONLY pocketoption live — the other rows must not move.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 850,
      source: "mobile",
    });

    const rows = await t.run((ctx) =>
      ctx.db.query("accounts").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
    );
    expect(rows).toHaveLength(3);
    const po = rows.filter((r) => r.broker === "pocketoption");
    const qx = rows.filter((r) => r.broker === "quotex");
    expect(po).toHaveLength(2);
    expect(qx).toHaveLength(1);

    const poDemo = po.find((r) => r.accountType === "demo");
    const poLive = po.find((r) => r.accountType === "live");
    // Only the pocketoption LIVE row re-priced; demo + quotex untouched.
    expect(poDemo?.balance).toBe(5000);
    expect(poLive?.balance).toBe(850);
    expect(poLive?.syncedFrom).toBe("mobile");
    expect(qx[0].balance).toBe(7777);
    expect(qx[0].syncedFrom).toBe("web");
  });

  it("_overlayStateForUser with a broker filter returns ONLY that broker's demo/live balances", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: 5000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "quotex",
      accountType: "demo",
      balance: 7777,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "iqoption",
      accountType: "live",
      balance: 4321,
      source: "web",
    });

    // The overlay on the QUOTEX cabinet asks for quotex only.
    const qx = await t.query(internal.trading.balanceBridge._overlayStateForUser, {
      userId,
      broker: "quotex",
    });
    expect(qx.accounts).toHaveLength(1);
    expect(qx.accounts[0].broker).toBe("quotex");
    expect(qx.accounts[0].accountType).toBe("demo");
    expect(qx.accounts[0].balance).toBe(7777);

    // The overlay on the POCKET OPTION cabinet asks for pocketoption only.
    const po = await t.query(internal.trading.balanceBridge._overlayStateForUser, {
      userId,
      broker: "pocketoption",
    });
    expect(po.accounts).toHaveLength(2);
    expect(po.accounts.every((a) => a.broker === "pocketoption")).toBe(true);
    expect(po.accounts.map((a) => a.accountType).sort()).toEqual(["demo", "live"]);
  });
});
