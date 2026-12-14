import { describe, expect, it } from "vitest";
import { BROKERS } from "@/convex/lib/constants";
import {
  QUANTORA_CONTRACTS,
  QUANTORA_MIN_DIGIT_SAMPLE,
  brokerSupportsContract,
  contractsForBroker,
  digitsFromCandles,
  quantoraAutoSignal,
  quantoraSignals,
} from "../quantora";
import type { Candle } from "../market";

const candle = (close: number, time = 0): Candle => ({
  time,
  open: close,
  high: close + 0.00002,
  low: close - 0.00002,
  close,
});

/** A flat candle series whose closes end in the given digits. */
function seriesFromDigits(digits: number[], pair = "EUR/USD OTC"): Candle[] {
  void pair;
  return digits.map((d, i) => candle(1.08 + d / 100000, i));
}

describe("quantora digit reads", () => {
  it("takes the last digit of each close at the pair's own decimals", () => {
    const digits = digitsFromCandles(
      [candle(1.08012), candle(1.08037), candle(1.08099)],
      "EUR/USD OTC",
    );
    expect(digits).toEqual([2, 7, 9]);
  });

  it("reads the precision the quote carries, not an empty 5th place", () => {
    // A 4-decimal FX quote: at 5 dp every price would end in 0 and fake EVEN.
    const digits = digitsFromCandles(
      [candle(1.0756), candle(1.0757), candle(1.0759)],
      "EUR/USD OTC",
    );
    expect(digits).toEqual([6, 7, 9]);
  });

  it("returns no digits for a window whose last digit never moves", () => {
    const digits = digitsFromCandles(
      Array.from({ length: 40 }, () => candle(1.08)),
      "EUR/USD OTC",
    );
    expect(digits).toEqual([]);
  });

  it("holds Even/Odd while the parity sits inside the noise", () => {
    const balanced = Array.from({ length: 100 }, (_, i) => i % 10);
    const signals = quantoraSignals(seriesFromDigits(balanced), "EUR/USD OTC");
    expect(signals.find((s) => s.contract === "EVEN_ODD")?.side).toBe("HOLD");
  });

  it("calls EVEN when the parity edge clears 95%", () => {
    // 80 of 100 even — a z of ~6, far outside noise.
    const digits = [...Array.from({ length: 80 }, (_, i) => (i % 5) * 2), 1, 3, 5, 7, 9, 1, 3, 5, 7, 9, 1, 3, 5, 7, 9, 1, 3, 5, 7];
    const signals = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC");
    const evenOdd = signals.find((s) => s.contract === "EVEN_ODD")!;
    expect(evenOdd.side).toBe("EVEN");
    expect(evenOdd.confidence).toBeGreaterThanOrEqual(90);
    expect(evenOdd.direction).toBeNull(); // digit contract — no BUY/SELL ticket
    expect(evenOdd.autoRoutable).toBe(false);
  });

  it("calls OVER when most closing digits are 5–9", () => {
    const digits = Array.from({ length: 100 }, (_, i) => 5 + (i % 5));
    const overUnder = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC").find(
      (s) => s.contract === "OVER_UNDER",
    )!;
    expect(overUnder.side).toBe("OVER");
    expect(overUnder.edge).toBeGreaterThan(0);
  });

  it("holds Match/Differ when no digit sits outside its fair share", () => {
    const digits = Array.from({ length: 100 }, (_, i) => i % 10);
    const match = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC").find(
      (s) => s.contract === "MATCH_DIFFER",
    )!;
    expect(match.side).toBe("HOLD");
  });

  it("needs a real digit sample before it reports a side", () => {
    const digits = Array.from({ length: QUANTORA_MIN_DIGIT_SAMPLE - 10 }, () => 2);
    const signals = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC");
    for (const s of signals.filter((x) => x.contract !== "RISE_FALL")) {
      expect(s.side).toBe("HOLD");
      expect(s.reason).toContain("needs");
    }
  });
});

describe("quantora Rise/Fall read", () => {
  const trend = (step: number): Candle[] =>
    Array.from({ length: 60 }, (_, i) => {
      const close = 1.08 + i * step;
      return { time: i, open: close - step, high: close + step, low: close - step, close };
    });

  it("gives a BUY ticket when structure rises", () => {
    const signals = quantoraSignals(trend(0.0001), "EUR/USD OTC");
    const rf = signals.find((s) => s.contract === "RISE_FALL")!;
    expect(rf.side).toBe("RISE");
    expect(rf.direction).toBe("BUY");
    expect(rf.autoRoutable).toBe(true);
    expect(rf.brokers).toHaveLength(BROKERS.length);
  });

  it("gives a SELL ticket when structure falls", () => {
    const rf = quantoraSignals(trend(-0.0001), "EUR/USD OTC").find(
      (s) => s.contract === "RISE_FALL",
    )!;
    expect(rf.side).toBe("FALL");
    expect(rf.direction).toBe("SELL");
  });

  it("holds on a flat window and on too few candles", () => {
    const flat = Array.from({ length: 60 }, (_, i) => candle(1.08, i));
    expect(
      quantoraSignals(flat, "EUR/USD OTC").find((s) => s.contract === "RISE_FALL")!
        .side,
    ).toBe("HOLD");
    expect(
      quantoraSignals([candle(1.08)], "EUR/USD OTC").find(
        (s) => s.contract === "RISE_FALL",
      )!.side,
    ).toBe("HOLD");
  });

  it("returns the Rise/Fall read only when it is not a hold", () => {
    const rising = quantoraSignals(trend(0.0001), "EUR/USD OTC");
    expect(quantoraAutoSignal(rising)?.direction).toBe("BUY");
    const flat = quantoraSignals(
      Array.from({ length: 60 }, (_, i) => candle(1.08, i)),
      "EUR/USD OTC",
    );
    expect(quantoraAutoSignal(flat)).toBeNull();
  });
});

describe("quantora broker compatibility", () => {
  it("lets every broker place Rise/Fall", () => {
    for (const b of BROKERS) {
      expect(brokerSupportsContract("RISE_FALL", b.id)).toBe(true);
      expect(contractsForBroker(b.id)).toContain("RISE_FALL");
    }
  });

  it("keeps the digit contracts Deriv-only", () => {
    expect(brokerSupportsContract("EVEN_ODD", "deriv")).toBe(true);
    expect(brokerSupportsContract("OVER_UNDER", "deriv")).toBe(true);
    expect(brokerSupportsContract("MATCH_DIFFER", "deriv")).toBe(true);
    for (const b of BROKERS.filter((x) => x.id !== "deriv")) {
      expect(contractsForBroker(b.id)).toEqual(["RISE_FALL"]);
    }
  });

  it("marks only Rise/Fall as auto-routable", () => {
    expect(
      QUANTORA_CONTRACTS.filter((c) => c.autoRoutable).map((c) => c.contract),
    ).toEqual(["RISE_FALL"]);
  });
});
