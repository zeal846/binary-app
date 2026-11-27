import { describe, expect, it } from "vitest";
import {
  DEFAULT_STRATEGY,
  STRATEGIES,
  clockTime,
  decideBinaryOutcome,
  formatCountdown,
  formatPrice,
  formatUsd,
  payoutForTimeframeIndex,
} from "@/lib/trading-utils";
import { MAX_PAYOUT_PCT, MIN_PAYOUT_PCT } from "@/convex/lib/constants";

describe("STRATEGIES", () => {
  it("never allows a consensus threshold below 90% (no gambling/martingale)", () => {
    for (const s of STRATEGIES) {
      expect(s.threshold).toBeGreaterThanOrEqual(90);
    }
  });

  it("has a sensible default strategy", () => {
    expect(DEFAULT_STRATEGY).toBe("AGGRESSIVE");
    expect(STRATEGIES.some((s) => s.id === DEFAULT_STRATEGY)).toBe(true);
  });
});

describe("payoutForTimeframeIndex", () => {
  it("scales from the minimum to the maximum payout across timeframes", () => {
    expect(payoutForTimeframeIndex(0)).toBe(MIN_PAYOUT_PCT); // 10s → 80%
    expect(payoutForTimeframeIndex(5)).toBe(MAX_PAYOUT_PCT); // 10m → 90%
  });

  it("is monotonically non-decreasing (longer expiries pay more)", () => {
    const payouts = [0, 1, 2, 3, 4, 5].map((i) => payoutForTimeframeIndex(i));
    for (let i = 1; i < payouts.length; i++) {
      expect(payouts[i]).toBeGreaterThanOrEqual(payouts[i - 1]);
    }
    for (const p of payouts) {
      expect(p).toBeGreaterThanOrEqual(MIN_PAYOUT_PCT);
      expect(p).toBeLessThanOrEqual(MAX_PAYOUT_PCT);
    }
  });
});

describe("formatUsd", () => {
  it("formats absolute values as USD", () => {
    expect(formatUsd(1234.5)).toBe("$1,234.50");
    expect(formatUsd(50)).toBe("$50.00");
  });

  it("adds an explicit sign when requested", () => {
    expect(formatUsd(123.4, { sign: true })).toBe("+$123.40");
    expect(formatUsd(-50, { sign: true })).toBe("−$50.00");
    expect(formatUsd(0, { sign: true })).toBe("$0.00");
  });
});

describe("formatPrice", () => {
  it("formats gold prices to 2 decimals", () => {
    expect(formatPrice(2364.85)).toBe("2,364.85");
    expect(formatPrice(2381.5)).toBe("2,381.50");
  });
});

describe("formatCountdown", () => {
  it("formats sub-minute durations with one decimal", () => {
    expect(formatCountdown(15_000)).toBe("15.0s");
    expect(formatCountdown(1500)).toBe("1.5s");
  });

  it("formats minute+ durations as m ss", () => {
    expect(formatCountdown(60_000)).toBe("1m 00s");
    expect(formatCountdown(90_500)).toBe("1m 30s");
  });

  it("clamps negative input to zero", () => {
    expect(formatCountdown(-5000)).toBe("0.0s");
  });
});

describe("clockTime", () => {
  it("renders HH:MM:SS", () => {
    const out = clockTime(new Date(2024, 0, 1, 9, 5, 7).getTime());
    expect(out).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });
});

describe("decideBinaryOutcome", () => {
  it("live mode: a BUY wins when the real close is above the entry strike", () => {
    expect(
      decideBinaryOutcome({
        live: true,
        direction: "BUY",
        entryPrice: 2364.85,
        outcomeOpen: 2364.8,
        outcomeClose: 2366.12,
      }),
    ).toBe(true);
  });

  it("live mode: a SELL wins when the real close is below the entry strike", () => {
    expect(
      decideBinaryOutcome({
        live: true,
        direction: "SELL",
        entryPrice: 2364.85,
        outcomeOpen: 2364.9,
        outcomeClose: 2363.4,
      }),
    ).toBe(true);
  });

  it("live mode: a BUY loses when the real close is below the entry strike", () => {
    expect(
      decideBinaryOutcome({
        live: true,
        direction: "BUY",
        entryPrice: 2364.85,
        outcomeOpen: 2364.8,
        outcomeClose: 2363.9,
      }),
    ).toBe(false);
  });

  it("live mode: an exact tie at the strike is not a win", () => {
    expect(
      decideBinaryOutcome({
        live: true,
        direction: "BUY",
        entryPrice: 2364.85,
        outcomeOpen: 2364.85,
        outcomeClose: 2364.85,
      }),
    ).toBe(false);
  });

  it("live mode without an entry strike falls back to the outcome candle", () => {
    expect(
      decideBinaryOutcome({
        live: true,
        direction: "BUY",
        entryPrice: null,
        outcomeOpen: 2364.8,
        outcomeClose: 2366.0,
      }),
    ).toBe(true);
  });

  it("simulated mode follows the generated outcome candle (up = BUY wins)", () => {
    expect(
      decideBinaryOutcome({
        live: false,
        direction: "BUY",
        outcomeOpen: 2364.8,
        outcomeClose: 2366.0,
      }),
    ).toBe(true);
    expect(
      decideBinaryOutcome({
        live: false,
        direction: "SELL",
        outcomeOpen: 2364.8,
        outcomeClose: 2366.0,
      }),
    ).toBe(false);
  });
});
