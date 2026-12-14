import { describe, expect, it } from "vitest";
import { BROKERS } from "@/convex/lib/constants";
import {
  QUANTORA_CONTRACTS,
  QUANTORA_MIN_DIGIT_SAMPLE,
  brokerSupportsContract,
  contractsForBroker,
  digitsFromCandles,
  measureRiseFallSetup,
  quantoraAutoSignal,
  quantoraSignals,
} from "../quantora";
import { LIVE_QUOTE_STALE_MS, LiveFeed } from "../market";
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

  it("calls MATCH only for a digit that is hot in both halves", () => {
    const digits = Array.from({ length: 120 }, (_, i) =>
      i % 4 === 0 ? 7 : i % 7,
    );
    const match = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC").find(
      (s) => s.contract === "MATCH_DIFFER",
    )!;
    expect(match.side).toBe("MATCH");
    expect(match.reason).toContain("both halves");
  });

  it("calls DIFFER for a digit that is cold in both halves", () => {
    const digits = Array.from({ length: 120 }, (_, i) =>
      i === 0 || i === 61 ? 7 : 1 + (i % 8),
    );
    const differ = quantoraSignals(seriesFromDigits(digits), "EUR/USD OTC").find(
      (s) => s.contract === "MATCH_DIFFER",
    )!;
    expect(differ.side).toBe("DIFFER");
    expect(differ.reason).toContain("cold in both halves");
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

  it("reports the measured hit rate of the same setup, not just the slope", () => {
    const read = measureRiseFallSetup(trend(0.0001), "EUR/USD OTC", 1)!;
    expect(read.direction).toBe("BUY");
    expect(read.sample).toBeGreaterThanOrEqual(20);
    expect(read.share).toBeGreaterThan(0.541);
    expect(read.z).toBeGreaterThan(1);
    const rf = quantoraSignals(trend(0.0001), "EUR/USD OTC", 1).find(
      (s) => s.contract === "RISE_FALL",
    )!;
    expect(rf.winRate).toBe(100);
    expect(rf.sample).toBe(read.sample);
  });

  it("clears the operator's top guide level (90) on a fully consistent setup", () => {
    // Gate fit: the confidence the engine reports for a clean measured read
    // must reach the highest selectable gate, or that setting could never
    // trade. A 100% same-setup record is the strongest read the engine can
    // see, so it has to clear 90.
    const rf = quantoraSignals(trend(0.0001), "EUR/USD OTC", 1).find(
      (s) => s.contract === "RISE_FALL",
    )!;
    expect(rf.winRate).toBe(100);
    expect(rf.confidence).toBeGreaterThanOrEqual(90);
  });

  it("holds a rising structure whose same setup closed at chance", () => {
    // A sawtooth with an upward EMA gap: the buy entries land on the top of
    // each tooth and close lower, so the measured hit rate sits under the
    // 85% payout break-even even though the moving averages point up.
    const saw = Array.from({ length: 90 }, (_, i) => {
      const close = 1.08 + i * 0.000025 + (i % 2 === 0 ? 0.00003 : -0.00003);
      return {
        time: i * 60_000,
        open: close,
        high: close + 0.00002,
        low: close - 0.00002,
        close,
      };
    });
    const read = measureRiseFallSetup(saw, "EUR/USD OTC", 60);
    expect(read).not.toBeNull();
    expect(read!.direction).toBe("BUY");
    expect(read!.share).toBeLessThanOrEqual(0.541);
    const rf = quantoraSignals(saw, "EUR/USD OTC", 60).find(
      (s) => s.contract === "RISE_FALL",
    )!;
    expect(rf.side).toBe("HOLD");
    expect(rf.reason).toContain("break-even");
  });

  it("holds every read on a stale live quote", () => {
    const candles = trend(0.0001);
    const stale = LIVE_QUOTE_STALE_MS + 1;
    const signals = quantoraSignals(candles, "EUR/USD OTC", 1, stale);
    for (const s of signals) {
      expect(s.side).toBe("HOLD");
      expect(s.reason).toContain("stale");
    }
    expect(quantoraAutoSignal(signals)).toBeNull();
    // A fresh quote leaves the read on.
    const fresh = quantoraSignals(candles, "EUR/USD OTC", 1, 2000);
    expect(fresh.find((s) => s.contract === "RISE_FALL")!.direction).toBe("BUY");
  });

  it("holds the board on a frozen live feed and reads again after a tick", () => {
    // The guard wired end to end: a real LiveFeed owns the quote age, the
    // engine reads it, and the auto source goes null while it is stale.
    const feed = new LiveFeed(1.085, "EUR/USD OTC");
    feed.seedHistory(40);
    const candles = trend(0.0001);
    // Seeded candles are not a quote, so a feed that never polled is stale.
    expect(feed.quoteAgeMs()).toBe(Infinity);
    expect(
      quantoraAutoSignal(quantoraSignals(candles, "EUR/USD OTC", 1, feed.quoteAgeMs())),
    ).toBeNull();
    // A tick, then a read past the threshold: every contract holds.
    feed.applyTick(1.087, 1_000);
    const frozen = quantoraSignals(
      candles,
      "EUR/USD OTC",
      1,
      feed.quoteAgeMs(LIVE_QUOTE_STALE_MS + 6_000),
    );
    expect(frozen.every((s) => s.side === "HOLD")).toBe(true);
    expect(frozen[0].reason).toContain("stale");
    expect(quantoraAutoSignal(frozen)).toBeNull();
    // One second after that tick the same candles read BUY again.
    const live = quantoraSignals(candles, "EUR/USD OTC", 1, feed.quoteAgeMs(2_000));
    expect(quantoraAutoSignal(live)?.direction).toBe("BUY");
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
  it("applies the same broker-neutral parameters to every broker", () => {
    // Every signal entry lists every broker — no broker-specific preference.
    const rising = Array.from({ length: 60 }, (_, i) =>
      candle(1.08 + i * 0.0001, i),
    );
    const all = quantoraSignals(rising, "EUR/USD OTC", 1);
    for (const s of all) {
      expect(s.brokers).toEqual(BROKERS.map((b) => b.id));
    }
    for (const b of BROKERS) {
      expect(brokerSupportsContract("RISE_FALL", b.id)).toBe(true);
      expect(contractsForBroker(b.id)).toContain("RISE_FALL");
    }
  });

  it("reads all four contract families for every broker", () => {
    for (const b of BROKERS) {
      expect(contractsForBroker(b.id)).toEqual([
        "RISE_FALL",
        "EVEN_ODD",
        "OVER_UNDER",
        "MATCH_DIFFER",
      ]);
      for (const c of ["EVEN_ODD", "OVER_UNDER", "MATCH_DIFFER"] as const) {
        expect(brokerSupportsContract(c, b.id)).toBe(true);
      }
    }
  });

  it("marks only Rise/Fall as auto-routable", () => {
    expect(
      QUANTORA_CONTRACTS.filter((c) => c.autoRoutable).map((c) => c.contract),
    ).toEqual(["RISE_FALL"]);
  });
});
