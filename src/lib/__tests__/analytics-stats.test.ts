import { TIMEFRAMES } from "@/convex/lib/constants";
import { payoutForTimeframeIndex } from "@/lib/trading-utils";
import {
  computeAgentAccuracy,
  computeAnalyticsStats,
  computeByBroker,
  computeByConfidenceTier,
  computeByDay,
  computeByDissent,
  computeDissentByDay,
  computeByMode,
  computeByTimeframe,
  computeByVolatility,
  computeVolatilityRegime,
  computeGuardByDay,
  computeGuardByTimeframe,
  computeGuardFiltered,
  computeGuardSavings,
  computeGuardStats,
  computeSavingsByDay,
  computeTodayStats,
} from "@/lib/analytics-stats";
import type { SettledTradeLike, SignalLike, GuardEventLike } from "@/lib/analytics-stats";
import { describe, expect, it } from "vitest";

const trade = (
  id: string,
  over: Partial<SettledTradeLike>,
): SettledTradeLike => ({
  _id: id,
  status: "win",
  result: 10,
  openedAt: Date.now(),
  expirySeconds: 10,
  broker: "pocketoption",
  accountType: "demo",
  direction: "BUY",
  confidence: 90,
  ...over,
});

const guard = (over: Partial<GuardEventLike> = {}): GuardEventLike => ({
  direction: "BUY",
  payout: 80,
  minPayout: 85,
  consensus: 92,
  at: Date.now(),
  ...over,
});

describe("computeAnalyticsStats", () => {
  it("computes win rate, P&L, profit factor and averages", () => {
    const t0 = 1_000_000;
    const settled = [
      trade("a", { openedAt: t0, status: "win", result: 10, confidence: 90 }),
      trade("b", { openedAt: t0 + 1, status: "win", result: 10, confidence: 85 }),
      trade("c", { openedAt: t0 + 2, status: "loss", result: -5, confidence: 80 }),
    ];
    const stats = computeAnalyticsStats(settled);
    expect(stats.total).toBe(3);
    expect(stats.wins).toBe(2);
    expect(stats.losses).toBe(1);
    expect(stats.winRate).toBeCloseTo(66.67, 1);
    expect(stats.net).toBe(15);
    expect(stats.grossWin).toBe(20);
    expect(stats.grossLoss).toBe(5);
    expect(stats.profitFactor).toBe(4);
    expect(stats.avgWin).toBe(10);
    expect(stats.avgLoss).toBe(5);
    expect(stats.avgConfWin).toBe(87.5);
    expect(stats.avgConfLoss).toBe(80);
  });

  it("builds the equity curve, drawdown and streaks", () => {
    const t0 = 1_000_000;
    const settled = [
      trade("a", { openedAt: t0, status: "win", result: 10 }),
      trade("b", { openedAt: t0 + 1, status: "win", result: 10 }),
      trade("c", { openedAt: t0 + 2, status: "loss", result: -5 }),
      trade("d", { openedAt: t0 + 3, status: "loss", result: -5 }),
    ];
    const stats = computeAnalyticsStats(settled);
    expect(stats.curve).toEqual([
      { i: 1, equity: 10 },
      { i: 2, equity: 20 },
      { i: 3, equity: 15 },
      { i: 4, equity: 10 },
    ]);
    expect(stats.maxDd).toBe(-10);
    expect(stats.best).toBe(2);
    expect(stats.worst).toBe(-2);
  });

  it("is zero-safe with an empty history", () => {
    const stats = computeAnalyticsStats([]);
    expect(stats.total).toBe(0);
    expect(stats.winRate).toBe(0);
    expect(stats.profitFactor).toBe(0);
    expect(stats.curve).toEqual([]);
    expect(stats.best).toBe(0);
    expect(stats.worst).toBe(0);
  });

  it("reports infinite profit factor when only wins exist", () => {
    const stats = computeAnalyticsStats([
      trade("a", { status: "win", result: 10 }),
    ]);
    expect(stats.profitFactor).toBe(Infinity);
  });
});

describe("computeByTimeframe", () => {
  it("groups by expiry seconds and filters empty buckets", () => {
    const byTf = computeByTimeframe([
      trade("a", { expirySeconds: TIMEFRAMES[0].seconds, status: "win" }),
      trade("b", {
        expirySeconds: TIMEFRAMES[0].seconds,
        status: "loss",
        result: -5,
      }),
    ]);
    expect(byTf).toHaveLength(1);
    expect(byTf[0].name).toBe(TIMEFRAMES[0].label);
    expect(byTf[0].trades).toBe(2);
    expect(byTf[0].winRate).toBe(50);
    expect(byTf[0].net).toBe(5);
  });

  it("accumulates net P&L per timeframe bucket", () => {
    const t0 = TIMEFRAMES[0].seconds;
    const t1 = TIMEFRAMES[1].seconds;
    const byTf = computeByTimeframe([
      trade("a", { expirySeconds: t0, status: "win", result: 10 }),
      trade("b", { expirySeconds: t0, status: "loss", result: -5 }),
      trade("c", { expirySeconds: t1, status: "loss", result: -10 }),
    ]);
    expect(byTf).toHaveLength(2);
    const first = byTf.find((x) => x.name === TIMEFRAMES[0].label)!;
    const second = byTf.find((x) => x.name === TIMEFRAMES[1].label)!;
    expect(first.net).toBe(5);
    expect(second.net).toBe(-10);
  });
});

describe("computeTodayStats + computeByDay", () => {
  it("only counts trades opened today", () => {
    const yesterday = Date.now() - 86_400_000;
    const today = computeTodayStats([
      trade("a", { openedAt: yesterday, status: "win" }),
      trade("b", { openedAt: Date.now(), status: "loss", result: -5 }),
    ]);
    expect(today.count).toBe(1);
    expect(today.net).toBe(-5);
    expect(today.winRate).toBe(0);
  });

  it("builds 7 daily buckets with today's net in the last slot", () => {
    const now = Date.now();
    const days = computeByDay([
      trade("a", { openedAt: now, status: "win", result: 10 }),
    ]);
    expect(days).toHaveLength(7);
    expect(days[6].net).toBe(10);
    expect(days[0].net).toBe(0);
  });
});

describe("computeAgentAccuracy", () => {
  it("scores correct votes, skips HOLDs and open trades", () => {
    const t0 = 1_000_000;
    const closed = trade("t1", { openedAt: t0, direction: "BUY", status: "win" });
    const open = trade("t2", { openedAt: t0, status: "open" });
    const signals: SignalLike[] = [
      {
        tradeId: "t1",
        agents: [
          { name: "A", vote: "BUY" }, // correct
          { name: "B", vote: "SELL" }, // wrong
          { name: "C", vote: "HOLD" }, // skipped
        ],
      },
      { tradeId: "t2", agents: [{ name: "A", vote: "BUY" }] }, // open → skipped
      { tradeId: null, agents: [{ name: "A", vote: "BUY" }] }, // no trade → skipped
    ];
    const byId = new Map([
      ["t1", closed],
      ["t2", open],
    ]);
    const acc = computeAgentAccuracy(signals, byId, "all", "all");
    expect(acc).toHaveLength(2);
    expect(acc.find((a) => a.name === "A")).toMatchObject({
      accuracy: 100,
      calls: 1,
    });
    expect(acc.find((a) => a.name === "B")).toMatchObject({
      accuracy: 0,
      calls: 1,
    });
  });

  it("applies broker + account-type scope filters", () => {
    const closed = trade("t1", { direction: "BUY", status: "win" });
    const signals: SignalLike[] = [
      { tradeId: "t1", agents: [{ name: "A", vote: "BUY" }] },
    ];
    const byId = new Map([["t1", closed]]);
    expect(
      computeAgentAccuracy(signals, byId, "pocketoption", "all"),
    ).toHaveLength(1);
    expect(
      computeAgentAccuracy(signals, byId, "otherbroker", "all"),
    ).toHaveLength(0);
  });
});

describe("guard analytics", () => {
  it("filters by direction", () => {
    const events = [guard({ direction: "BUY" }), guard({ direction: "SELL" })];
    expect(computeGuardFiltered(events, "BUY", "all")).toHaveLength(1);
    expect(computeGuardFiltered(events, "SELL", "all")).toHaveLength(1);
    expect(computeGuardFiltered(events, "all", "all")).toHaveLength(2);
  });

  it("filters by timeframe via the expected payout bucket", () => {
    const payout0 = payoutForTimeframeIndex(0);
    const events = [
      guard({ payout: payout0 }),
      guard({ payout: payoutForTimeframeIndex(1) }),
    ];
    const filtered = computeGuardFiltered(events, "all", TIMEFRAMES[0].id);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].payout).toBe(payout0);
  });

  it("computes totals, buys/sells, avg consensus and avg gap", () => {
    const events = [
      guard({ direction: "BUY", consensus: 90, minPayout: 85, payout: 80 }),
      guard({ direction: "SELL", consensus: 94, minPayout: 85, payout: 80 }),
    ];
    const stats = computeGuardStats(events);
    expect(stats).toEqual({
      total: 2,
      buys: 1,
      sells: 1,
      avgConsensus: 92,
      avgGap: 5,
    });
  });

  it("keeps the payout-gap average clean of dissent-reasoned holds", () => {
    const events = [
      // Payout hold — real 5pp gap.
      guard({ direction: "BUY", consensus: 90, minPayout: 85, payout: 80 }),
      // Dissent holds can happen with the payout perfectly fine (even above
      // the minimum) — they must not skew the average payout gap.
      guard({ direction: "SELL", consensus: 94, minPayout: 85, payout: 80, reason: "dissent" }),
      guard({ direction: "BUY", consensus: 88, minPayout: 80, payout: 90, reason: "dissent" }),
    ];
    const stats = computeGuardStats(events);
    expect(stats.total).toBe(3);
    expect(stats.avgConsensus).toBe((90 + 94 + 88) / 3);
    expect(stats.avgGap).toBe(5); // only the payout hold contributes
  });

  it("keeps the payout-gap average and savings clean of spike holds", () => {
    const events = [
      guard({ reason: "payout" }),
      guard({ reason: "dissent" }),
      guard({ reason: "spike" }),
      guard({ reason: "spike" }),
    ];
    const stats = computeGuardStats(events);
    expect(stats.total).toBe(4);
    // Only the payout hold contributes to the payout-gap average.
    expect(stats.avgGap).toBe(5);

    const savings = computeGuardSavings(events, 10, 50);
    expect(savings.payoutHolds).toBe(1);
    expect(savings.dissentHolds).toBe(1);
    expect(savings.spikeHolds).toBe(2);
    expect(savings.spikeRiskAvoided).toBe(20);
    expect(savings.spikeExpectedSaved).toBe(10); // 20 × (1 - 0.5)
  });

  it("buckets holds by day and by timeframe payout", () => {
    const payout0 = payoutForTimeframeIndex(0);
    const events = [guard({ at: Date.now(), payout: payout0 })];
    const byDay = computeGuardByDay(events);
    expect(byDay).toHaveLength(7);
    expect(byDay[6].holds).toBe(1);

    const byTf = computeGuardByTimeframe(events);
    expect(byTf).toHaveLength(1);
    expect(byTf[0].payout).toBe(payout0);
    expect(byTf[0].holds).toBe(1);
  });

  it("estimates guard savings and the 30-day trend", () => {
    const events = [guard(), guard(), guard()];
    const savings = computeGuardSavings(events, 10, 66.67);
    expect(savings.riskAvoided).toBe(30);
    expect(savings.expectedSaved).toBeCloseTo(30 * (1 - 66.67 / 100), 1);

    const trend = computeSavingsByDay(events, 10, 50);
    expect(trend).toHaveLength(30);
    expect(trend[29].holds).toBe(3);
    expect(trend[29].saved).toBe(15);
    expect(trend[0].saved).toBe(0);
  });

  it("splits guard savings between payout holds and dissent holds", () => {
    const events = [
      guard(), // legacy → payout
      guard({ reason: "payout" }),
      guard({ reason: "dissent" }),
      guard({ reason: "dissent" }),
    ];
    const savings = computeGuardSavings(events, 10, 50);
    expect(savings.payoutHolds).toBe(2);
    expect(savings.dissentHolds).toBe(2);
    expect(savings.riskAvoided).toBe(40);
    expect(savings.dissentRiskAvoided).toBe(20);
    expect(savings.dissentExpectedSaved).toBe(10); // 20 × (1 - 0.5)
    expect(savings.expectedSaved).toBe(20); // 40 × 0.5
  });

  it("splits win rate and net P&L by execution mode", () => {
    const settled = [
      trade("a", { mode: "auto", status: "win", result: 8 }),
      trade("b", { mode: "auto", status: "loss", result: -10 }),
      trade("c", { mode: "auto", status: "win", result: 8 }),
      trade("d", { mode: "manual", status: "win", result: 8 }),
      trade("e", { mode: "manual", status: "loss", result: -10 }),
    ];
    const byMode = computeByMode(settled);

    expect(byMode).toHaveLength(2);
    const auto = byMode.find((m) => m.mode === "auto")!;
    const manual = byMode.find((m) => m.mode === "manual")!;
    expect(auto.trades).toBe(3);
    expect(auto.wins).toBe(2);
    expect(auto.winRate).toBeCloseTo(66.67, 1);
    expect(auto.net).toBe(6);
    expect(manual.trades).toBe(2);
    expect(manual.wins).toBe(1);
    expect(manual.winRate).toBe(50);
    expect(manual.net).toBe(-2);
  });

  it("treats trades without a recorded mode as auto", () => {
    const byMode = computeByMode([trade("a", { status: "win" })]);
    expect(byMode).toHaveLength(1);
    expect(byMode[0].mode).toBe("auto");
    expect(byMode[0].trades).toBe(1);
  });

  it("drops empty mode buckets", () => {
    expect(computeByMode([])).toHaveLength(0);
    expect(computeByMode([trade("a", { mode: "manual" })])).toHaveLength(1);
  });
});

describe("computeByConfidenceTier", () => {
  it("buckets trades against the confidence guide and drops empty tiers", () => {
    const settled = [
      trade("a", { confidence: 69, status: "loss", result: -10 }),
      trade("b", { confidence: 72, status: "win", result: 10 }),
      trade("c", { confidence: 78, status: "loss", result: -10 }),
      trade("d", { confidence: 84, status: "win", result: 10 }),
      trade("e", { confidence: 91, status: "win", result: 10 }),
      trade("f", { confidence: 96, status: "loss", result: -10 }),
    ];
    const tiers = computeByConfidenceTier(settled);
    const names = tiers.map((t) => t.name);
    // Every populated tier shows; 85–89 is absent because no trade landed there.
    // The guide now spans 50–90, so sub-70 confidence buckets as 65–69%.
    expect(names).toEqual(["65–69%", "70–74%", "75–79%", "80–84%", "90+%"]);
    const under70 = tiers.find((t) => t.name === "65–69%")!;
    const top = tiers.find((t) => t.name === "90+%")!;
    expect(under70.winRate).toBe(0);
    expect(under70.trades).toBe(1);
    expect(under70.net).toBe(-10);
    expect(top.winRate).toBe(50);
    expect(top.trades).toBe(2);
    expect(top.net).toBe(0);
  });

  it("returns no buckets for empty input", () => {
    expect(computeByConfidenceTier([])).toHaveLength(0);
  });
});

describe("computeByBroker", () => {
  it("groups win rate and net P&L per broker, sorted by trade count", () => {
    const settled = [
      trade("a", { broker: "pocketoption", status: "win", result: 8 }),
      trade("b", { broker: "pocketoption", status: "loss", result: -10 }),
      trade("c", { broker: "quotex", status: "win", result: 8 }),
      trade("d", { broker: "quotex", status: "win", result: 8 }),
      trade("e", { broker: "quotex", status: "loss", result: -10 }),
    ];
    const byBroker = computeByBroker(settled);
    expect(byBroker).toHaveLength(2);
    expect(byBroker[0].id).toBe("quotex"); // 3 trades, first by sort
    expect(byBroker[0].label).toBe("QUOTEX");
    expect(byBroker[0].winRate).toBeCloseTo(66.67, 1);
    expect(byBroker[0].net).toBe(6);
    const po = byBroker.find((b) => b.id === "pocketoption")!;
    expect(po.label).toBe("POCKET OPTION");
    expect(po.winRate).toBe(50);
    expect(po.net).toBe(-2);
  });

  it("falls back to an upper-cased id label for unknown brokers", () => {
    const byBroker = computeByBroker([trade("a", { broker: "nobroker" })]);
    expect(byBroker[0].label).toBe("NOBROKER");
  });

  it("returns no brokers for empty input", () => {
    expect(computeByBroker([])).toHaveLength(0);
  });
});

describe("computeByVolatility", () => {
  it("buckets win rate and net P&L by regime band, defaulting legacy trades to normal", () => {
    const settled = [
      trade("a", { entryVolatility: 0.7, status: "win", result: 8 }),
      trade("b", { entryVolatility: 0.75, status: "loss", result: -10 }),
      trade("c", { status: "win", result: 8 }), // legacy → normal
      trade("d", { entryVolatility: 1.2, status: "loss", result: -10 }),
      trade("e", { entryVolatility: 1.4, status: "win", result: 8 }),
    ];
    const byVol = computeByVolatility(settled);
    const names = byVol.map((x) => x.name);
    expect(names).toEqual(["Calm <0.85×", "Normal 0.85–1.15×", "Choppy >1.15×"]);
    const calm = byVol.find((x) => x.name === "Calm <0.85×")!;
    const normal = byVol.find((x) => x.name === "Normal 0.85–1.15×")!;
    const choppy = byVol.find((x) => x.name === "Choppy >1.15×")!;
    expect(calm.winRate).toBe(50);
    expect(calm.trades).toBe(2);
    expect(calm.net).toBe(-2); // 8 - 10
    expect(normal.winRate).toBe(100);
    expect(normal.trades).toBe(1);
    expect(choppy.winRate).toBe(50);
    expect(choppy.net).toBe(-2); // 8 - 10
  });

  it("derives the header regime from the average entry volatility", () => {
    const settled = [
      trade("a", { entryVolatility: 0.7, status: "win" }),
      trade("b", { entryVolatility: 1.4, status: "loss" }),
    ];
    const regime = computeVolatilityRegime(settled);
    expect(regime?.label).toBe("Normal"); // avg 1.05
    expect(regime?.avgVol).toBe(1.05);
    expect(regime?.samples).toBe(2);
  });

  it("returns null for the header regime until volatility is recorded", () => {
    expect(computeVolatilityRegime([trade("a", { status: "win" })])).toBeNull();
    expect(computeVolatilityRegime([])).toBeNull();
  });

  it("labels choppy regimes at the extremes", () => {
    const choppy = computeVolatilityRegime([
      trade("a", { entryVolatility: 1.3, status: "win" }),
      trade("b", { entryVolatility: 1.5, status: "loss" }),
    ]);
    expect(choppy?.label).toBe("Choppy");
    const calm = computeVolatilityRegime([
      trade("c", { entryVolatility: 0.6, status: "win" }),
    ]);
    expect(calm?.label).toBe("Calm");
  });
});

describe("computeByDissent", () => {
  it("buckets win rate and net P&L by dissent band, dropping empty bands", () => {
    const settled = [
      trade("a", { dissent: 5, status: "win", result: 8 }),
      trade("b", { dissent: 12, status: "loss", result: -10 }),
      trade("c", { dissent: 12, status: "win", result: 8 }),
      trade("d", { dissent: 45, status: "loss", result: -10 }),
      trade("e", { dissent: 55, status: "loss", result: -10 }),
    ];
    const byDissent = computeByDissent(settled);
    const names = byDissent.map((x) => x.name);
    // 20–29 and 30–39 have no trades.
    expect(names).toEqual(["0–9%", "10–19%", "40%+"]);
    const low = byDissent.find((x) => x.name === "0–9%")!;
    const high = byDissent.find((x) => x.name === "40%+")!;
    expect(low.winRate).toBe(100);
    expect(low.net).toBe(8);
    expect(high.trades).toBe(2);
    expect(high.winRate).toBe(0);
    expect(high.net).toBe(-20);
  });

  it("treats trades without a recorded dissent as 0–9% (legacy safe)", () => {
    const byDissent = computeByDissent([trade("a", { status: "win" })]);
    expect(byDissent).toHaveLength(1);
    expect(byDissent[0].name).toBe("0–9%");
    expect(byDissent[0].winRate).toBe(100);
  });

  it("returns no bands for empty input", () => {
    expect(computeByDissent([])).toHaveLength(0);
  });
});

describe("computeDissentByDay", () => {
  it("averages the day's entry dissent over the last 7 days", () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const today = d.getTime();
    const settled = [
      trade("a", { openedAt: today + 1000, dissent: 10 }),
      trade("b", { openedAt: today + 2000, dissent: 30 }),
      trade("c", { openedAt: today - 86_400_000 + 5000, dissent: 50 }),
    ];
    const byDay = computeDissentByDay(settled);
    expect(byDay).toHaveLength(7);
    // Today: (10 + 30) / 2 → 20; yesterday: 50; older days: 0.
    expect(byDay[6].dissent).toBe(20);
    expect(byDay[5].dissent).toBe(50);
    expect(byDay[0].dissent).toBe(0);
  });

  it("reads zero for days with no trades", () => {
    const byDay = computeDissentByDay([]);
    expect(byDay).toHaveLength(7);
    for (const day of byDay) expect(day.dissent).toBe(0);
  });
});
