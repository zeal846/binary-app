import { api } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL trading-trades tests — run against an actual in-memory Convex backend
 * (real schema, real indexes, real function modules). No mocks: these call the
 * genuine mutations/queries, including the auth gate. They prove the
 * server-side "one trade at a time" guarantee that BOTH execution modes
 * (manual physical clicks and auto non-physical calls) rely on.
 */
describe("Trading trades (real backend)", () => {
  async function seedDemo() {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    await harness.mutation(api.trading.accounts.ensure, { broker: "pocketoption" });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;
    return { t, harness, userId, demo };
  }

  it("place debits the account and opens exactly one trade + signal row", async () => {
    const { t, harness, userId, demo } = await seedDemo();
    const start = demo.balance;

    const res = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      dissent: 15,
      entryVolatility: 1.4,
      payoutPct: 85,
      agents: [{ name: "CLAUDE", vote: "BUY", confidence: 92 }],
    });
    expect(res.tradeId).toBeTruthy();

    const account = await t.run((ctx) => ctx.db.get(demo._id));
    expect(account?.balance).toBe(start - 10);

    const trades = await t.run((ctx) =>
      ctx.db
        .query("trades")
        .withIndex("by_user_status", (q) =>
          q.eq("userId", userId).eq("status", "open"),
        )
        .collect(),
    );
    // Exactly one open trade — the one-at-a-time contract.
    expect(trades).toHaveLength(1);
    expect(trades[0].direction).toBe("BUY");
    expect(trades[0].confidence).toBe(92);
    // The dissent guard's read at open is recorded for analytics.
    expect(trades[0].dissent).toBe(15);
    // The live volatility ratio at open is recorded for regime analytics.
    expect(trades[0].entryVolatility).toBe(1.4);

    const signals = await t.run((ctx) =>
      ctx.db
        .query("signals")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    expect(signals.length).toBeGreaterThanOrEqual(1);
    expect(signals[0].direction).toBe("BUY");
  });

  it("rejects a second place while a trade is open (one trade at a time)", async () => {
    const { harness, demo } = await seedDemo();

    await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });

    await expect(
      harness.mutation(api.trading.trades.place, {
        accountId: demo._id,
        direction: "SELL",
        amount: 10,
        expirySeconds: 30,
        confidence: 90,
        payoutPct: 85,
        agents: [],
      }),
    ).rejects.toThrow("One trade at a time");
  });

  it("settle credits stake + profit on a win; a loss only ever costs $1 (any mode, any stake)", async () => {
    const { t, harness, demo } = await seedDemo();
    const start = demo.balance;

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 100,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });

    // Make the trade due (the demo accelerator delays settle; force the clock).
    await t.run((ctx) =>
      ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }),
    );

    const win = await harness.mutation(api.trading.trades.settle, {
      tradeId,
      won: true,
    });
    expect(win.ok).toBe(true);
    expect(win.result).toBe(85); // 100 * 85% = 85

    const afterWin = await t.run((ctx) => ctx.db.get(demo._id));
    // start − 100 stake, then +100 stake +85 profit → start + 85.
    expect(afterWin?.balance).toBe(start + 85);

    const closed = await t.run((ctx) => ctx.db.get(tradeId));
    expect(closed?.status).toBe("win");

    // AUTO-mode loss — the $1 risk rule: the executed stake is $50, but only
    // $1 is ever deducted on a LOSS, so the settled result caps at -$1 and
    // the ledger refunds everything above the cap (50 - 1 = 49 returned at
    // settlement). The same rule applies to manual mode (next test).
    const { tradeId: lossId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "SELL",
      amount: 50,
      expirySeconds: 30,
      confidence: 88,
      payoutPct: 85,
      agents: [],
      mode: "auto",
    });
    await t.run((ctx) => ctx.db.patch(lossId, { settleAt: Date.now() - 1 }));

    const beforeLoss = await t.run((ctx) => ctx.db.get(demo._id));
    const loss = await harness.mutation(api.trading.trades.settle, {
      tradeId: lossId,
      won: false,
    });
    expect(loss.ok).toBe(true);
    expect(loss.result).toBe(-1);

    const afterLoss = await t.run((ctx) => ctx.db.get(demo._id));
    // The full stake was debited at open; on a loss everything above the $1
    // auto-trade risk cap is refunded — the net damage is exactly $1.
    expect(afterLoss?.balance).toBe(beforeLoss!.balance + 49);
    expect(afterLoss?.balance).toBe(afterWin!.balance - 1);

    const closedLoss = await t.run((ctx) => ctx.db.get(lossId));
    expect(closedLoss?.status).toBe("loss");
    expect(closedLoss?.result).toBe(-1);
  });

  it("a manual (physical-click) trade is also capped at $1 on a loss", async () => {
    const { t, harness, demo } = await seedDemo();

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 40,
      expirySeconds: 30,
      confidence: 90,
      payoutPct: 85,
      agents: [],
      mode: "manual",
    });
    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));

    const before = await t.run((ctx) => ctx.db.get(demo._id));
    const loss = await harness.mutation(api.trading.trades.settle, {
      tradeId,
      won: false,
    });
    expect(loss.ok).toBe(true);
    // The $1 loss rule applies to BOTH execution modes: a manual trade with
    // a $40 stake still only deducts $1 on a LOSS.
    expect(loss.result).toBe(-1);

    const after = await t.run((ctx) => ctx.db.get(demo._id));
    // The full stake was debited at open; everything above the $1 cap is
    // refunded at settlement (40 - 1 = 39 returned → net damage is $1).
    expect(after?.balance).toBe(before!.balance + 39);

    const closed = await t.run((ctx) => ctx.db.get(tradeId));
    expect(closed?.status).toBe("loss");
    expect(closed?.result).toBe(-1);
  });

  it("settle is guarded by the demo settle clock (too early is rejected)", async () => {
    const { t, harness, demo } = await seedDemo();

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });
    // Force the trade far into the future → settlement is refused.
    await t.run((ctx) =>
      ctx.db.patch(tradeId, { settleAt: Date.now() + 60_000 }),
    );

    const res = await harness.mutation(api.trading.trades.settle, {
      tradeId,
      won: true,
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("too early");
  });

  it("place rejects amounts below the $1 minimum and above the balance", async () => {
    const { harness, demo } = await seedDemo();

    await expect(
      harness.mutation(api.trading.trades.place, {
        accountId: demo._id,
        direction: "BUY",
        amount: 0.5,
        expirySeconds: 30,
        confidence: 92,
        payoutPct: 85,
        agents: [],
      }),
    ).rejects.toThrow("Minimum risk is $1.");

    await expect(
      harness.mutation(api.trading.trades.place, {
        accountId: demo._id,
        direction: "BUY",
        amount: demo.balance + 1,
        expirySeconds: 30,
        confidence: 92,
        payoutPct: 85,
        agents: [],
      }),
    ).rejects.toThrow("Insufficient balance");
  });

  it("mutations require a signed-in user", async () => {
    const { t, demo } = await seedDemo();
    await expect(
      t.mutation(api.trading.trades.place, {
        accountId: demo._id,
        direction: "BUY",
        amount: 10,
        expirySeconds: 30,
        confidence: 92,
        payoutPct: 85,
        agents: [],
      }),
    ).rejects.toThrow("Not authenticated");
  });

  it("records how the trade was executed (mode) for truthful analytics", async () => {
    const { t, harness, userId, demo } = await seedDemo();

    // Manual execution (physical click).
    const manual = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 5,
      expirySeconds: 30,
      confidence: 90,
      payoutPct: 85,
      agents: [],
      mode: "manual",
    });

    const rows = await t.run((ctx) =>
      ctx.db
        .query("trades")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const manualRow = rows.find((r) => r._id === manual.tradeId);
    expect(manualRow?.mode).toBe("manual");

    // Settle so a second (auto, non-physical) trade may be placed — force
    // the demo-accelerated clock first, as the other settle tests do.
    await t.run((ctx) =>
      ctx.db.patch(manual.tradeId, { settleAt: Date.now() - 1 }),
    );
    await harness.mutation(api.trading.trades.settle, {
      tradeId: manual.tradeId,
      won: true,
    });
    const auto = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "SELL",
      amount: 5,
      expirySeconds: 30,
      confidence: 91,
      payoutPct: 85,
      agents: [],
      mode: "auto",
    });

    const rows2 = await t.run((ctx) =>
      ctx.db
        .query("trades")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const autoRow = rows2.find((r) => r._id === auto.tradeId);
    expect(autoRow?.mode).toBe("auto");
  });

  it("list is owner-scoped and includes the placed trade", async () => {
    const { t, harness, demo } = await seedDemo();

    await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });

    const listed = await harness.query(api.trading.trades.list);
    expect(listed).toHaveLength(1);
    expect(listed[0].direction).toBe("BUY");

    // Signed-out reads degrade to an empty list.
    const other = await t.query(api.trading.trades.list);
    expect(other).toHaveLength(0);
  });
});
