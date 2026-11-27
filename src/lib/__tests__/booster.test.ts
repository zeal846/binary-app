import { describe, expect, it } from "vitest";
import {
  applyAgentWeights,
  BAND_FLOOR,
  bandLockCheck,
  bandOf,
  breakerGateCheck,
  computeAgentWeights,
  computeBandStats,
  deriveBreakerState,
  INITIAL_BREAKER,
  nextBreakerState,
  resetBreaker,
  smoothedAccuracy,
  weightFromAccuracy,
  type BoosterTradeLike,
} from "@/lib/booster";

// ---------------------------------------------------------------------------
// Adaptive agent weighting
// ---------------------------------------------------------------------------

describe("adaptive agent weighting", () => {
  it("keeps every agent at 1.0 when no settled history exists", () => {
    const weights = computeAgentWeights(
      [{ agents: [{ name: "CLAUDE", vote: "BUY", confidence: 80 }] }],
      [],
      "all",
      "all",
    );
    expect(Object.keys(weights)).toHaveLength(0); // no history → no adjustment
  });

  it("promotes agents with realized edge above the 50% baseline", () => {
    // 6 correct of 8 → raw 75%, smoothed ≈ 70% → weight ≈ 1.6
    const trades: BoosterTradeLike[] = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      direction: "BUY",
      status: "win",
      broker: "pocketoption",
      accountType: "demo",
    }));
    const weights = computeAgentWeights(
      trades.map((t) => ({
        tradeId: t.id,
        agents: [{ name: "CLAUDE", vote: "BUY" as const, confidence: 80 }],
      })),
      trades,
      "all",
      "all",
    );
    expect(weights.CLAUDE).toBeGreaterThan(1);
  });

  it("demotes agents whose votes repeatedly lost", () => {
    const trades: BoosterTradeLike[] = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      direction: "BUY",
      status: "loss",
      broker: "pocketoption",
      accountType: "demo",
    }));
    const weights = computeAgentWeights(
      trades.map((t) => ({
        tradeId: t.id,
        agents: [{ name: "CLAUDE", vote: "BUY" as const, confidence: 80 }],
      })),
      trades,
      "all",
      "all",
    );
    expect(weights.CLAUDE).toBeLessThan(1);
  });

  it("respects the 0.5–2.0 clamp", () => {
    expect(weightFromAccuracy(1)).toBe(2); // clamped
    expect(weightFromAccuracy(0)).toBe(0.5); // clamped
    expect(weightFromAccuracy(0.5)).toBe(1); // baseline unchanged
  });

  it("filters weights by broker/account context", () => {
    const trades: BoosterTradeLike[] = Array.from({ length: 6 }, (_, i) => ({
      id: `t${i}`,
      direction: "BUY",
      status: "win",
      broker: "pocketoption",
      accountType: "live",
    }));
    const weights = computeAgentWeights(
      trades.map((t) => ({
        tradeId: t.id,
        agents: [{ name: "DEEPSEEK", vote: "BUY" as const, confidence: 80 }],
      })),
      trades,
      "pocketoption",
      "live",
    );
    expect(weights.DEEPSEEK).toBeGreaterThan(1);
    // Other context → no data for that agent.
    const none = computeAgentWeights(
      trades.map((t) => ({
        tradeId: t.id,
        agents: [{ name: "DEEPSEEK", vote: "BUY" as const, confidence: 80 }],
      })),
      trades,
      "quotex",
      "demo",
    );
    expect(none.DEEPSEEK).toBeUndefined();
  });

  it("scales confidence by weight but never below 1 or above 100", () => {
    const out = applyAgentWeights(
      [
        { name: "A", vote: "BUY", confidence: 80 },
        { name: "B", vote: "SELL", confidence: 40 },
      ],
      { A: 1.5, B: 0.5 },
    );
    expect(out[0].confidence).toBe(100); // 80 * 1.5 → clamped
    expect(out[1].confidence).toBe(20);
  });

  it("never re-weights NEURAL_NETWORK (the meta-arbiter)", () => {
    const out = applyAgentWeights(
      [{ name: "NEURAL_NETWORK", vote: "BUY", confidence: 76 }],
      { NEURAL_NETWORK: 2 },
    );
    expect(out[0].confidence).toBe(76);
  });

  it("Laplace smoothing keeps a tiny hot streak honest", () => {
    // 2 of 2 raw = 100%, but the 3-call prior pulls it to ~71%.
    expect(smoothedAccuracy(2, 2)).toBeCloseTo((2 + 1.5) / 5);
  });
});

// ---------------------------------------------------------------------------
// Realized-band lock
// ---------------------------------------------------------------------------

describe("realized band lock", () => {
  const mkTrade = (
    id: string,
    status: "win" | "loss",
    confidence: number,
    result = status === "win" ? 8 : -1,
  ) => ({
    id,
    direction: "BUY",
    status,
    broker: "all",
    accountType: "all",
    confidence,
    result,
  });

  it("maps consensus into the right band", () => {
    expect(bandOf(70)).toBe("low");
    expect(bandOf(89.9)).toBe("low");
    expect(bandOf(90)).toBe("medium");
    expect(bandOf(94.9)).toBe("medium");
    expect(bandOf(95)).toBe("highest");
  });

  it("blocks consensus below the operator's minimum band", () => {
    const lock = bandLockCheck(75, "medium", null);
    expect(lock.blocked).toBe(true);
    expect(lock.floor).toBe(BAND_FLOOR.medium);
  });

  it("allows consensus at or above the minimum band", () => {
    expect(bandLockCheck(92, "medium", null).blocked).toBe(false);
  });

  it("holds a band with fewer than 5 settled trades (unproven)", () => {
    const stats = computeBandStats([mkTrade("t1", "win", 92)]);
    const lock = bandLockCheck(92, "low", stats);
    expect(lock.blocked).toBe(true);
    expect(lock.detail).toContain("≥5 settled trades");
  });

  it("holds a proven-weak band whose realized win rate misses the target", () => {
    const trades = Array.from({ length: 10 }, (_, i) => mkTrade(`t${i}`, i < 5 ? "win" : "loss", 92));
    const stats = computeBandStats(trades); // 50% < 70% target
    const lock = bandLockCheck(92, "low", stats);
    expect(lock.blocked).toBe(true);
    expect(lock.detail).toContain("realizing");
  });

  it("unlocks a band with ≥5 settled trades at ≥ target win rate", () => {
    const trades = Array.from({ length: 8 }, (_, i) => mkTrade(`t${i}`, i < 6 ? "win" : "loss", 92));
    const stats = computeBandStats(trades); // 75% ≥ 70%
    expect(stats.find((s) => s.band === "medium")?.unlocked).toBe(true);
    expect(bandLockCheck(92, "low", stats).blocked).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Loss-streak circuit breaker
// ---------------------------------------------------------------------------

describe("loss-streak breaker", () => {
  it("stays armed with no losses", () => {
    const gate = breakerGateCheck(INITIAL_BREAKER, 70);
    expect(gate.blocked).toBe(false);
  });

  it("does not trip before the configured streak", () => {
    const s1 = nextBreakerState(INITIAL_BREAKER, "loss", 1000);
    expect(s1.consecutiveLosses).toBe(1);
    expect(s1.coolUntil).toBe(0);
    expect(breakerGateCheck(s1, 95, 2000).blocked).toBe(false);
  });

  it("trips at maxLossStreak with a cooldown + medium re-arm band", () => {
    let s = INITIAL_BREAKER;
    s = nextBreakerState(s, "loss", 1000);
    s = nextBreakerState(s, "loss", 1000);
    s = nextBreakerState(s, "loss", 1000);
    expect(s.trips).toBe(1);
    expect(s.coolUntil).toBe(1000 + 5 * 60_000);
    expect(s.rearmBand).toBe("medium");
  });

  it("blocks during the cooldown", () => {
    const state = { ...INITIAL_BREAKER, coolUntil: 60_000, consecutiveLosses: 3, trips: 1 };
    const gate = breakerGateCheck(state, 95, 10_000);
    expect(gate.blocked).toBe(true);
    expect(gate.reason).toBe("cooldown");
  });

  it("re-arms only on a signal at or above the re-arm band floor", () => {
    const state = { ...INITIAL_BREAKER, rearmBand: "medium" as const, coolUntil: 0, trips: 1 };
    expect(breakerGateCheck(state, 80, 10_000).blocked).toBe(true);
    expect(breakerGateCheck(state, 80, 10_000).reason).toBe("rearm");
    expect(breakerGateCheck(state, 90, 10_000).blocked).toBe(false);
  });

  it("a win resets everything", () => {
    let s = nextBreakerState(INITIAL_BREAKER, "loss", 1000);
    s = nextBreakerState(s, "loss", 1000);
    s = nextBreakerState(s, "win", 1000);
    expect(s.consecutiveLosses).toBe(0);
    expect(s.coolUntil).toBe(0);
    expect(s.rearmBand).toBeNull();
  });

  it("resetBreaker returns a fully armed state", () => {
    expect(resetBreaker()).toEqual(INITIAL_BREAKER);
  });

  it("derives the breaker state from the real settled history", () => {
    const settledAsc = [
      { status: "loss" as const, closedAt: 1000 },
      { status: "loss" as const, closedAt: 2000 },
      { status: "loss" as const, closedAt: 3000 }, // trip #1
      { status: "win" as const, closedAt: 4000 }, // reset
      { status: "loss" as const, closedAt: 5000 },
    ];
    const s = deriveBreakerState(settledAsc);
    expect(s.trips).toBe(1);
    expect(s.coolUntil).toBe(3000 + 5 * 60_000);
    // Win cleared the re-arm; the trailing loss starts a fresh 1-loss streak.
    expect(s.rearmBand).toBeNull();
    expect(s.consecutiveLosses).toBe(1);
  });
});
