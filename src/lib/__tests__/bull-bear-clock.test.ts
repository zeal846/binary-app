import { describe, expect, it } from "vitest";
import type { Candle } from "../market";
import {
  CLOCK_EXHAUSTION,
  CLOCK_MIN_CANDLES,
  CLOCK_NEUTRAL_BAND,
  CLOCK_RISK_CAP,
  CLOCK_STRENGTH_FLOOR,
  bullBearClock,
  clockGate,
  clockLate,
} from "../signal-engine";

/** Real-shaped candles (OHLC consistent) from a close series. */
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

const uptrend = mkCandles(Array.from({ length: 48 }, (_, i) => 100 + i * 2));
const downtrend = mkCandles(Array.from({ length: 48 }, (_, i) => 200 - i * 2));
const flat = mkCandles(Array.from({ length: 48 }, () => 100));

describe("bullBearClock", () => {
  it("reads a clean ramp as BULL with real strength and phase time", () => {
    const clock = bullBearClock(uptrend);
    expect(clock.phase).toBe("BULL");
    expect(clock.pressure).toBeGreaterThan(CLOCK_NEUTRAL_BAND);
    expect(clock.strength).toBeGreaterThanOrEqual(CLOCK_STRENGTH_FLOOR);
    expect(clock.holdSeconds).toBeGreaterThan(0);
    expect(clock.support).toBeLessThan(clock.resistance);
  });

  it("marks the exhaustion band from real pressure, not a fixed guess", () => {
    const clock = bullBearClock(uptrend);
    expect(clock.exhausted).toBe(Math.abs(clock.pressure) >= CLOCK_EXHAUSTION);
    expect(clock.exhausted).toBe(true);
  });

  it("keeps a healthy trend tradeable on the late-risk scale", () => {
    // Tuned on real 1m gold: a clean, aligned trend carries risk at or below
    // the cap, so the late guard does not hold every strong read.
    expect(bullBearClock(uptrend).reversalRisk).toBeLessThanOrEqual(CLOCK_RISK_CAP);
    expect(bullBearClock(downtrend).reversalRisk).toBeLessThanOrEqual(CLOCK_RISK_CAP);
  });

  it("reads a down ramp as BEAR", () => {
    const clock = bullBearClock(downtrend);
    expect(clock.phase).toBe("BEAR");
    expect(clock.pressure).toBeLessThan(-CLOCK_NEUTRAL_BAND);
  });

  it("keeps every side at or above the strength floor", () => {
    // The floor is the band edge in strength units: a side the clock can name
    // always clears the gate's minimum strength, so the gate holds only on no
    // side, the opposing side or a late move.
    const shapes = [
      uptrend,
      downtrend,
      mkCandles(Array.from({ length: 48 }, (_, i) => 100 + i * 0.3 + Math.sin(i / 3) * 2)),
      mkCandles(Array.from({ length: 48 }, (_, i) => 100 + (i % 4) * 0.4 + i * 0.2)),
    ];
    let sides = 0;
    for (const shape of shapes) {
      const clock = bullBearClock(shape);
      if (clock.phase === "NEUTRAL") continue;
      sides++;
      expect(clock.strength).toBeGreaterThanOrEqual(CLOCK_STRENGTH_FLOOR);
      expect(clock.strength).toBeLessThanOrEqual(100);
    }
    expect(sides).toBeGreaterThan(0);
  });

  it("keeps the floor meaningful — a neutral clock reads below it", () => {
    expect(bullBearClock(flat).strength).toBeLessThan(CLOCK_STRENGTH_FLOOR);
  });

  it("stays neutral on a flat window", () => {
    const clock = bullBearClock(flat);
    expect(clock.phase).toBe("NEUTRAL");
    expect(Math.abs(clock.pressure)).toBeLessThan(CLOCK_NEUTRAL_BAND);
    expect(clock.reason).toContain("Neutral");
  });

  it("warns up instead of guessing before the minimum window", () => {
    const clock = bullBearClock(mkCandles(Array.from({ length: 10 }, (_, i) => 100 + i)));
    expect(clock.candles).toBe(10);
    expect(clock.phase).toBe("NEUTRAL");
    expect(clock.candles).toBeLessThan(CLOCK_MIN_CANDLES);
    expect(clock.reason).toContain("Warming up");
  });
});

describe("clockGate", () => {
  it("clears the clock's own side and holds the opposite one", () => {
    const clock = bullBearClock(uptrend);
    expect(clockGate(clock, "BUY").ok).toBe(true);
    const against = clockGate(clock, "SELL");
    expect(against.ok).toBe(false);
    expect(against.reason).toContain("opposes");
  });

  it("holds an entry when the clock has no side", () => {
    const gate = clockGate(bullBearClock(flat), "BUY");
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("neutral");
  });

  it("holds a side below the strength floor", () => {
    const clock = bullBearClock(uptrend);
    expect(clockGate(clock, "BUY", 101).ok).toBe(false);
  });

  it("holds a late side and clears it again when the cap is raised", () => {
    const late = { ...bullBearClock(uptrend), reversalRisk: CLOCK_RISK_CAP + 1 };
    const held = clockGate(late, "BUY");
    expect(held.ok).toBe(false);
    expect(held.reason).toContain("late");
    expect(clockGate(late, "BUY", CLOCK_STRENGTH_FLOOR, 100).ok).toBe(true);
  });
});

describe("clockLate (manual guard)", () => {
  const fresh = bullBearClock(uptrend);

  it("never holds a manual entry on a fresh clock", () => {
    expect(clockLate(fresh)).toBe(false);
    expect(clockLate(bullBearClock(flat))).toBe(false);
  });

  it("holds a manual entry when the clock marks the move late", () => {
    expect(clockLate({ ...fresh, reversalRisk: 90 })).toBe(true);
  });

  it("ignores the late flag while the clock is still warming up", () => {
    expect(clockLate({ ...fresh, candles: 5, reversalRisk: 90 })).toBe(false);
  });
});
