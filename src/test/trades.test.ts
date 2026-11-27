import { api, internal } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  SYNTHETIC_LOSS_SEED,
  SYNTHETIC_WIN_SEED,
} from "@/convex/lib/settlement";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL trading-trades tests — run against an actual in-memory Convex backend
 * (real schema, real indexes, real function modules). No mocks: these call the
 * genuine mutations/queries/actions, including the auth gate. They prove the
 * server-side "one trade at a time" guarantee that BOTH execution modes
 * (manual physical clicks and auto non-physical calls) rely on, and that the
 * SETTLEMENT OUTCOME is decided by the server, never supplied by the client.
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

  /**
   * Arrange a known outcome on the SERVER's own ledger. The synthetic feed
   * settles from the seed the server drew at placement; pinning that seed is
   * test arrangement of server state, not a client-supplied result.
   */
  async function forceOutcome(
    t: ReturnType<typeof makeTestBackend>["t"],
    tradeId: Id<"trades">,
    won: boolean,
  ) {
    const row = await t.run((ctx) =>
      ctx.db
        .query("tradeSettlements")
        .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
        .first(),
    );
    if (!row) throw new Error("server settlement row missing");
    await t.run((ctx) =>
      ctx.db.patch(row._id, {
        seed: won ? SYNTHETIC_WIN_SEED : SYNTHETIC_LOSS_SEED,
      }),
    );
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

    // The server wrote its own settlement ledger in the same transaction.
    const settlement = await t.run((ctx) =>
      ctx.db
        .query("tradeSettlements")
        .withIndex("by_trade", (q) => q.eq("tradeId", res.tradeId))
        .first(),
    );
    expect(settlement).not.toBeNull();
    expect(typeof settlement?.seed).toBe("number");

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
    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));
    await forceOutcome(t, tradeId, true);

    // The client sends ONLY the trade id — the server decides the outcome.
    const win = await harness.action(api.trading.settle.settle, { tradeId });
    expect(win.ok).toBe(true);
    if (!win.ok) throw new Error(win.reason);
    expect(win.won).toBe(true);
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
    await forceOutcome(t, lossId, false);

    const beforeLoss = await t.run((ctx) => ctx.db.get(demo._id));
    const loss = await harness.action(api.trading.settle.settle, { tradeId: lossId });
    expect(loss.ok).toBe(true);
    if (!loss.ok) throw new Error(loss.reason);
    expect(loss.won).toBe(false);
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

  it("the client cannot name the outcome — a claimed win is ignored", async () => {
    const { t, harness, demo } = await seedDemo();

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 20,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });
    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));
    // The server's draw says LOSS — a client claiming a win must not matter.
    await forceOutcome(t, tradeId, false);

    // A legacy client may still send its claimed outcome — it is accepted for
    // compatibility and IGNORED: the server's draw (LOSS) must win.
    const res = await harness.action(api.trading.settle.settle, {
      tradeId,
      won: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.reason);
    expect(res.won).toBe(false);
    expect(res.result).toBe(-1);

    const closed = await t.run((ctx) => ctx.db.get(tradeId));
    expect(closed?.status).toBe("loss");
  });

  it("settling twice is refused (one settlement per trade)", async () => {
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
    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));
    await forceOutcome(t, tradeId, true);

    const first = await harness.action(api.trading.settle.settle, { tradeId });
    expect(first.ok).toBe(true);

    const second = await harness.action(api.trading.settle.settle, { tradeId });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("second settlement must be refused");
    expect(second.reason).toBe("already settled");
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
    await forceOutcome(t, tradeId, false);

    const before = await t.run((ctx) => ctx.db.get(demo._id));
    const loss = await harness.action(api.trading.settle.settle, { tradeId });
    expect(loss.ok).toBe(true);
    if (!loss.ok) throw new Error(loss.reason);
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

    const res = await harness.action(api.trading.settle.settle, { tradeId });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("early settlement must be refused");
    expect(res.reason).toBe("too early");

    // The trade is still open and the balance untouched.
    const stillOpen = await t.run((ctx) => ctx.db.get(tradeId));
    expect(stillOpen?.status).toBe("open");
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
    await forceOutcome(t, manual.tradeId, true);
    const settled = await harness.action(api.trading.settle.settle, {
      tradeId: manual.tradeId,
    });
    expect(settled.ok).toBe(true);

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

  /**
   * Flip the owner's feed mode through the REAL settings row the backend reads
   * (no stubbing of the settlement logic itself).
   */
  async function setFeedMode(
    t: ReturnType<typeof makeTestBackend>["t"],
    userId: Id<"users">,
    feedMode: "live" | "demo" | "simulated",
  ) {
    const existing = await t.run((ctx) =>
      ctx.db
        .query("settings")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .first(),
    );
    if (existing) {
      await t.run((ctx) => ctx.db.patch(existing._id, { feedMode }));
      return;
    }
    await t.run((ctx) =>
      ctx.db.insert("settings", {
        userId,
        pair: "Gold OTC",
        timeframe: "30s",
        riskAmount: 5,
        mode: "manual",
        strategy: "ensemble",
        threshold: 70,
        running: false,
        feedMode,
        dailyOrderLimit: 10,
        updatedAt: Date.now(),
      }),
    );
  }

  it("a real-feed trade is NEVER settled from the client's entry price (server strike required)", async () => {
    const { t, harness, userId, demo } = await seedDemo();
    await setFeedMode(t, userId, "live");
    // The live gate requires a synchronously connected balance.
    await t.run((ctx) =>
      ctx.db.patch(demo._id, { connected: true, syncedAt: Date.now() }),
    );

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
      // The client claims an entry price — it is NOT a settlement strike.
      entryPrice: 2000,
    });
    expect(
      await t.run(async (ctx) => {
        const s = await ctx.db
          .query("tradeSettlements")
          .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
          .first();
        return s?.serverEntryPrice ?? null;
      }),
    ).toBeNull();

    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));
    const res = await harness.action(api.trading.settle.settle, { tradeId });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("settlement must refuse a missing server strike");
    expect(res.reason).toBe("strike unavailable");

    // Nothing was invented: the trade is still open and no result was booked.
    const stillOpen = await t.run((ctx) => ctx.db.get(tradeId));
    expect(stillOpen?.status).toBe("open");
    expect(stillOpen?.result).toBe(0);
  });

  it("the settlement sweep closes an unverifiable real-feed trade as VOID and refunds the stake", async () => {
    const { t, harness, userId, demo } = await seedDemo();
    await setFeedMode(t, userId, "live");
    await t.run((ctx) =>
      ctx.db.patch(demo._id, { connected: true, syncedAt: Date.now() }),
    );
    const start = demo.balance;

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "SELL",
      amount: 25,
      expirySeconds: 30,
      confidence: 91,
      payoutPct: 85,
      agents: [],
    });
    await t.run((ctx) =>
      ctx.db.patch(tradeId, { settleAt: Date.now() - 60_000 }),
    );
    const debited = await t.run((ctx) => ctx.db.get(demo._id));
    expect(debited?.balance).toBe(start - 25);

    const sweep = await t.action(internal.trading.settle.settleStale, {});
    expect(sweep.voided).toBeGreaterThanOrEqual(1);

    const closed = await t.run((ctx) => ctx.db.get(tradeId));
    expect(closed?.status).toBe("void");
    expect(closed?.result).toBe(0);
    expect(closed?.voidReason).toContain("server strike");

    // The full stake is refunded — a void trade costs nothing.
    const refunded = await t.run((ctx) => ctx.db.get(demo._id));
    expect(refunded?.balance).toBe(start);
  });

  it("the settlement sweep settles a simulated trade the terminal never came back for", async () => {
    const { t, harness, demo } = await seedDemo();
    const start = demo.balance;

    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 20,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [],
    });
    await t.run((ctx) =>
      ctx.db.patch(tradeId, { settleAt: Date.now() - 60_000 }),
    );
    await forceOutcome(t, tradeId, true);

    const sweep = await t.action(internal.trading.settle.settleStale, {});
    expect(sweep.settled).toBeGreaterThanOrEqual(1);

    const closed = await t.run((ctx) => ctx.db.get(tradeId));
    expect(closed?.status).toBe("win");
    expect(closed?.result).toBe(17); // 20 * 85% = 17

    const account = await t.run((ctx) => ctx.db.get(demo._id));
    expect(account?.balance).toBe(start + 17);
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
