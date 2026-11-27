import { describe, expect, it } from "vitest";
import type { Candle } from "../market";
import {
  directionQualityGate,
  efficiencyRatio,
  QUALITY_EFFICIENCY_FLOOR,
  QUALITY_MIN_CANDLES,
} from "../signal-engine";

/** Build real-shaped candles from a close series (OHLC consistent). */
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

const upCloses = Array.from({ length: 48 }, (_, i) => 100 + i * 2);
const downCloses = Array.from({ length: 48 }, (_, i) => 200 - i * 2);
// Pure sideways zig-zag — every step forward is given straight back.
const chopCloses = Array.from(
  { length: 48 },
  (_, i) => 100 + (i % 2 === 0 ? 6 : -6),
);

const uptrend = mkCandles(upCloses);
const downtrend = mkCandles(downCloses);
const chop = mkCandles(chopCloses);

describe("efficiencyRatio", () => {
  it("reads a clean one-way path at (or near) 1.0", () => {
    expect(efficiencyRatio(uptrend)).toBeCloseTo(1, 5);
    expect(efficiencyRatio(downtrend)).toBeCloseTo(1, 5);
  });

  it("reads a sideways zig-zag below the chop floor", () => {
    expect(efficiencyRatio(chop)).toBeLessThan(QUALITY_EFFICIENCY_FLOOR);
  });
});

describe("directionQualityGate", () => {
  it("holds when there is not enough candle history (warm-up)", () => {
    const short = mkCandles(upCloses.slice(0, QUALITY_MIN_CANDLES - 1));
    const res = directionQualityGate(short, "BUY");
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("Warming up");
  });

  it("allows BUY on a rising selected timeframe", () => {
    const res = directionQualityGate(uptrend, "BUY");
    expect(res.ok).toBe(true);
    expect(res.reason).toBeNull();
    expect(res.trendAligned).toBe(true);
    expect(res.htfAligned).toBe(true);
  });

  it("blocks SELL against an up-slope (trend misalignment)", () => {
    const res = directionQualityGate(uptrend, "SELL");
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("Trend misaligned");
    expect(res.trendAligned).toBe(false);
  });

  it("allows SELL on a falling selected timeframe", () => {
    const res = directionQualityGate(downtrend, "SELL");
    expect(res.ok).toBe(true);
    expect(res.reason).toBeNull();
  });

  it("blocks BUY against a down-slope (trend misalignment)", () => {
    const res = directionQualityGate(downtrend, "BUY");
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("Trend misaligned");
  });

  it("blocks BOTH directions in a chop regime (no clean path)", () => {
    const buy = directionQualityGate(chop, "BUY");
    const sell = directionQualityGate(chop, "SELL");
    expect(buy.ok).toBe(false);
    expect(sell.ok).toBe(false);
    expect(buy.reason).toContain("Chop regime");
    expect(sell.reason).toContain("Chop regime");
  });

  it("blocks an entry the higher-timeframe structure opposes", () => {
    // Sharp dip on the selected timeframe (EMA8 flipped below EMA21) inside
    // a strong ×5 block uptrend: BUY is misaligned with the short slope and
    // SELL is opposed by the higher-timeframe structure — both held.
    const flipped = mkCandles([
      ...Array.from({ length: 40 }, (_, i) => 100 + i * 4),
      ...Array.from({ length: 7 }, (_, i) => 256 - i * 20),
    ]);
    const buy = directionQualityGate(flipped, "BUY");
    expect(buy.ok).toBe(false);
    expect(buy.reason).toContain("Trend misaligned");

    const sell = directionQualityGate(flipped, "SELL");
    expect(sell.ok).toBe(false);
    expect(sell.reason).toContain("Higher-timeframe trend opposes");
    expect(sell.trendAligned).toBe(true);
    expect(sell.htfAligned).toBe(false);
  });
});
