import { describe, expect, it } from "vitest";
import type { Candle } from "../market";
import type { AgentVote, Vote } from "../signal-engine";
import {
  QUINTET_AGREEMENT,
  QUINTET_MIN_CANDLES,
  neuralArbitrate,
  quintetVerdict,
  runEnsemble,
} from "../signal-engine";

/**
 * Real-shaped candles (OHLC consistent) from a close series — the same
 * structure the live feed delivers, never random noise.
 */
function mkCandles(closes: number[]): Candle[] {
  return closes.map((close, i) => {
    const open = i === 0 ? closes[0] : closes[i - 1];
    return {
      time: i * 1000,
      open,
      close,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
    };
  });
}

const vote = (name: string, v: Vote, confidence: number): AgentVote => ({
  name,
  vote: v,
  confidence,
});

const uptrend = mkCandles(Array.from({ length: 48 }, (_, i) => 100 + i * 2));
const downtrend = mkCandles(Array.from({ length: 48 }, (_, i) => 200 - i * 2));
// Mid-trend pause — 44 rising bars then a shallow 6-bar pullback: the trend
// trio (MA/Vortex) and the momentum reads (Stochastic) disagree, so the
// panel must stay inconclusive instead of forcing a side.
const paused = mkCandles([
  ...Array.from({ length: 44 }, (_, i) => 100 + i * 1.5),
  ...Array.from({ length: 6 }, (_, i) => 164.5 - i * 1.5),
]);

describe("quintetVerdict", () => {
  it("cannot conclude before the minimum candle window (warm-up)", () => {
    const q = quintetVerdict(mkCandles(Array.from({ length: 29 }, (_, i) => 100 + i)));
    expect(q.conclusive).toBe(false);
    expect(q.direction).toBe("HOLD");
    expect(q.strength).toBe(0);
    expect(q.reason).toContain("Warming up");
    expect(q.indicators).toHaveLength(0);
  });

  it("reads all five indicators from the real candles on a warm window", () => {
    const q = quintetVerdict(uptrend);
    expect(q.indicators).toHaveLength(5);
    const names = q.indicators.map((i) => i.name);
    expect(names).toEqual(["Moving Averages", "MACD", "Vortex", "Stochastic", "CCI"]);
    for (const ind of q.indicators) {
      expect(ind.confidence).toBeGreaterThanOrEqual(0);
      expect(ind.confidence).toBeLessThanOrEqual(100);
      expect(ind.value.length).toBeGreaterThan(0);
    }
  });

  it("concludes BUY on a clean uptrend with ≥3 of 5 agreement", () => {
    const q = quintetVerdict(uptrend);
    expect(q.conclusive).toBe(true);
    expect(q.direction).toBe("BUY");
    expect(q.agreement).toBeGreaterThanOrEqual(QUINTET_AGREEMENT);
    expect(q.strength).toBeGreaterThanOrEqual(55);
    expect(q.strength).toBeLessThanOrEqual(97);
    expect(q.reason).toBeNull();
  });

  it("concludes SELL on a clean downtrend (mirror of the uptrend)", () => {
    const q = quintetVerdict(downtrend);
    expect(q.conclusive).toBe(true);
    expect(q.direction).toBe("SELL");
    expect(q.agreement).toBeGreaterThanOrEqual(QUINTET_AGREEMENT);
  });

  it("agrees the Moving Averages read is a trend read — BUY up, SELL down", () => {
    const up = quintetVerdict(uptrend).indicators.find((i) => i.name === "Moving Averages");
    const down = quintetVerdict(downtrend).indicators.find((i) => i.name === "Moving Averages");
    expect(up?.vote).toBe("BUY");
    expect(down?.vote).toBe("SELL");
  });

  it("agrees the Vortex read follows directional movement (VI+ dominates up)", () => {
    const up = quintetVerdict(uptrend).indicators.find((i) => i.name === "Vortex");
    const down = quintetVerdict(downtrend).indicators.find((i) => i.name === "Vortex");
    expect(up?.vote).toBe("BUY");
    expect(down?.vote).toBe("SELL");
  });

  it("stays inconclusive on a mid-trend pause instead of forcing a side", () => {
    const q = quintetVerdict(paused);
    expect(q.conclusive).toBe(false);
    expect(q.direction).toBe("HOLD");
    expect(q.strength).toBe(0);
    expect(q.reason).toBeTruthy();
    // The reads are still surfaced so the console can show the split.
    expect(q.indicators).toHaveLength(5);
  });
});

describe("QUINTET on the agent board", () => {
  it("votes with the warm ensemble as one more named profile", () => {
    const agents = runEnsemble(uptrend);
    const q = agents.find((a) => a.name === "QUINTET");
    expect(q).toBeDefined();
    expect(q!.confidence).toBeGreaterThanOrEqual(60);
    expect(["BUY", "SELL", "HOLD"]).toContain(q!.vote);
  });
});

describe("neuralArbitrate — QUINTET confluence veto", () => {
  const G = 90;
  const allBuy = [
    vote("A1", "BUY", 92), vote("A2", "BUY", 90), vote("A3", "BUY", 95),
    vote("A4", "BUY", 88), vote("S1", "SELL", 70),
  ];
  const allSell = [
    vote("S1", "SELL", 92), vote("S2", "SELL", 90), vote("S3", "SELL", 95),
    vote("S4", "SELL", 88), vote("A1", "BUY", 70),
  ];

  it("allows a board direction the panel agrees with", () => {
    const r = neuralArbitrate(allBuy, "ensemble", true, G, uptrend);
    expect(r.direction).toBe("BUY");
    expect(r.reason).toBeUndefined();
    expect(r.strength).toBeGreaterThan(0);
  });

  it("holds to standby when the panel reads the OPPOSITE side, with a reason", () => {
    const r = neuralArbitrate(allSell, "ensemble", true, G, uptrend);
    expect(r.direction).toBe("HOLD");
    expect(r.strength).toBe(0);
    expect(r.reason).toContain("Quintet opposes");
    expect(r.reason).toContain("BUY");
  });

  it("holds to standby when the panel cannot conclude (inconclusive), with a reason", () => {
    const r = neuralArbitrate(allBuy, "ensemble", true, G, paused);
    expect(r.direction).toBe("HOLD");
    expect(r.strength).toBe(0);
    expect(r.reason).toContain("Quintet inconclusive");
  });

  it("leaves boards without a candle window untouched (no veto)", () => {
    const r = neuralArbitrate(allSell, "ensemble", true, G);
    expect(r.direction).toBe("SELL");
    expect(r.reason).toBeUndefined();
  });

  it("does not resurrect a board that was already held by the scan rules", () => {
    // Balanced board — the ensemble rules hold it before the veto matters.
    const split = [
      vote("A1", "BUY", 85), vote("A2", "BUY", 80),
      vote("S1", "SELL", 85), vote("S2", "SELL", 80),
    ];
    const r = neuralArbitrate(split, "ensemble", false, G, uptrend);
    expect(r.direction).toBe("HOLD");
  });

  it("applies identically under the dissemble scan", () => {
    // The board carries 84% of its directional weight on BUY, so the blended
    // dissemble strength reads 89. A 85 bar isolates the veto itself from the
    // gate admission test.
    const dissembleGate = 85;
    const ok = neuralArbitrate(allBuy, "dissemble", true, dissembleGate, uptrend);
    expect(ok.direction).toBe("BUY");
    const vetoed = neuralArbitrate(allSell, "dissemble", true, dissembleGate, uptrend);
    expect(vetoed.direction).toBe("HOLD");
    expect(vetoed.reason).toContain("Quintet opposes");
  });
});

describe("quintet minimum window", () => {
  it("matches the ensemble warm-up requirement", () => {
    expect(QUINTET_MIN_CANDLES).toBe(30);
  });
});
