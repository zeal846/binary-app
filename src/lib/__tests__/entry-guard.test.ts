import { describe, expect, it } from "vitest";
import {
  BAND_GUARD_SPREAD_MULT,
  BAND_LONG_CAP_MULT,
  bandGuardCheck,
  bandGuardMult,
  bandLongCap,
  medianRange,
  pullbackArmed,
  pullbackEligible,
  pullbackLevel,
  pullbackStillWanted,
  pullbackTouched,
} from "../entry-guard";
import type { Candle } from "../market";

const candle = (open: number, high: number, low: number, close: number, time = 0): Candle => ({
  open,
  high,
  low,
  close,
  time,
});

const window = (count: number, range: number): Candle[] =>
  Array.from({ length: count }, (_, i) => candle(100, 100 + range, 100, 100, i));

describe("pullback entry", () => {
  it("places the limit 0.5x the trigger range against the side", () => {
    const trigger = candle(100, 102, 99, 101); // range 3
    expect(pullbackLevel(trigger, "BUY")).toBeCloseTo(99.5);
    expect(pullbackLevel(trigger, "SELL")).toBeCloseTo(102.5);
  });

  it("has no limit on a zero-range candle", () => {
    expect(pullbackLevel(candle(100, 100, 100, 100), "BUY")).toBeNull();
  });

  it("fills only when a candle trades through the limit", () => {
    expect(pullbackTouched(99.5, "BUY", candle(101, 101, 99, 100))).toBe(true);
    expect(pullbackTouched(99.5, "BUY", candle(101, 101, 99.6, 100))).toBe(false);
    expect(pullbackTouched(102.5, "SELL", candle(101, 102.6, 101, 102))).toBe(true);
    expect(pullbackTouched(102.5, "SELL", candle(101, 102.4, 101, 102))).toBe(false);
  });

  it("runs only on the expiries it was measured on", () => {
    expect(pullbackEligible(60)).toBe(true);
    expect(pullbackEligible(180)).toBe(true);
    expect(pullbackEligible(300)).toBe(true);
    expect(pullbackEligible(30)).toBe(false);
    expect(pullbackEligible(600)).toBe(false);
  });
});

describe("pullback wiring", () => {
  // The auto loop arms a limit only through pullbackArmed() and keeps it only
  // through pullbackStillWanted(), so these two rules ARE the wiring.
  it("never arms when the operator switch is OFF", () => {
    expect(pullbackArmed(false, 60)).toBe(false);
    expect(pullbackArmed(false, 180)).toBe(false);
    expect(pullbackArmed(false, 300)).toBe(false);
    // ON keeps the measured expiries and nothing else.
    expect(pullbackArmed(true, 60)).toBe(true);
    expect(pullbackArmed(true, 300)).toBe(true);
    expect(pullbackArmed(true, 30)).toBe(false);
    expect(pullbackArmed(true, 600)).toBe(false);
  });

  it("keeps a resting limit only while it is still wanted", () => {
    const base = {
      enabled: true,
      samePair: true,
      sameTimeframe: true,
      expiresAt: 1_000,
      now: 900,
    };
    expect(pullbackStillWanted(base)).toBe(true);
    // The switch goes OFF -> the armed limit is dropped.
    expect(pullbackStillWanted({ ...base, enabled: false })).toBe(false);
    // Pair or timeframe change -> dropped.
    expect(pullbackStillWanted({ ...base, samePair: false })).toBe(false);
    expect(pullbackStillWanted({ ...base, sameTimeframe: false })).toBe(false);
    // Expiry reached -> dropped (and one tick after).
    expect(pullbackStillWanted({ ...base, now: 1_000 })).toBe(true);
    expect(pullbackStillWanted({ ...base, now: 1_001 })).toBe(false);
  });
});

/** 240 candles: the pair's own normal level, then the recent window. */
const longWindow = (longRange: number, recentRange: number): Candle[] => [
  ...window(180, longRange),
  ...window(60, recentRange),
];

describe("band guard", () => {
  it("scales the spread multiple with the expiry", () => {
    expect(bandGuardMult(10)).toBe(1);
    expect(bandGuardMult(30)).toBe(1);
    expect(bandGuardMult(60)).toBe(2);
    expect(bandGuardMult(180)).toBe(3);
    expect(bandGuardMult(300)).toBe(3);
    expect(bandGuardMult(600)).toBe(3);
    expect(bandLongCap(60)).toBe(1);
    expect(bandLongCap(180)).toBe(BAND_LONG_CAP_MULT);
  });

  it("holds a quiet 60 s window against the pair's own median", () => {
    // Gold: 0.3 spread, own median 1, recent 60 bars 0.5 -> floor 0.6.
    const quiet = bandGuardCheck(longWindow(1, 0.5), "Gold OTC", 60);
    expect(quiet.blocked).toBe(true);
    expect(quiet.typical).toBeCloseTo(0.5);
    expect(quiet.long).toBeCloseTo(1);
    expect(quiet.floor).toBeCloseTo(0.6);
  });

  it("holds a quiet 3-minute window against 3x the spread", () => {
    // 3m keeps the audited 3x rule; the cap only bounds it.
    const quiet = bandGuardCheck(longWindow(1, 0.5), "Gold OTC", 180);
    expect(quiet.blocked).toBe(true);
    expect(quiet.floor).toBeCloseTo(BAND_GUARD_SPREAD_MULT * 0.3);
  });

  it("only asks a sub-minute candle to cover the spread", () => {
    // 10s and 30s were never measured; the fair rule is 1x the spread.
    const sub = bandGuardCheck(longWindow(1, 0.4), "Gold OTC", 10);
    expect(sub.floor).toBeCloseTo(0.3);
    expect(sub.blocked).toBe(false);
  });

  it("passes a window whose normal candle clears the spread", () => {
    const loud = bandGuardCheck(window(60, 2), "Gold OTC", 180);
    expect(loud.blocked).toBe(false);
    expect(loud.floor).toBeCloseTo(BAND_GUARD_SPREAD_MULT * 0.3);
  });

  it("uses the pair's own spread", () => {
    // EUR/USD OTC: 1 pip spread, 3m ticket -> 3-pip floor.
    const fx = bandGuardCheck(window(60, 0.0002), "EUR/USD OTC", 180);
    expect(fx.floor).toBeCloseTo(0.0003);
    expect(fx.blocked).toBe(true);
    expect(bandGuardCheck(window(60, 0.0004), "EUR/USD OTC", 180).blocked).toBe(false);
  });

  it("never drops the floor under the pair's spread", () => {
    // A near-flat FX window: the cap cannot undercut the 1-pip spread.
    const deadPair = bandGuardCheck(window(240, 0.00001), "EUR/USD OTC", 60);
    expect(deadPair.floor).toBeCloseTo(0.0001);
    expect(deadPair.blocked).toBe(true);
  });

  it("keeps a 1-pip FX pair tradeable on a 60 s ticket", () => {
    // EUR/USD: own median 1.2 pips, 60 s -> floor = min(2 x 1 pip, 1.2) = 1.2.
    const fx = bandGuardCheck(longWindow(0.00012, 0.00012), "EUR/USD OTC", 60);
    expect(fx.floor).toBeCloseTo(0.00012);
    // A slightly quieter recent window still trades at its own level.
    expect(fx.blocked).toBe(false);
    const quieter = bandGuardCheck(longWindow(0.00012, 0.0001), "EUR/USD OTC", 60);
    expect(quieter.blocked).toBe(true);
    expect(quieter.floor).toBeCloseTo(0.00012);
  });

  it("does not block without a history", () => {
    expect(bandGuardCheck([], "Gold OTC", 180).blocked).toBe(false);
  });

  it("holds a flat window — no range is the quietest market, not a pass", () => {
    const flat = Array.from({ length: 60 }, (_, i) => candle(100, 100, 100, 100, i));
    expect(bandGuardCheck(flat, "Gold OTC", 180).blocked).toBe(true);
    expect(bandGuardCheck(flat, "EUR/USD OTC", 60).blocked).toBe(true);
  });

  it("takes the median range of the last 60 candles", () => {
    const candles = [...window(60, 1), candle(100, 110, 90, 100, 99)];
    // The last 60 bars are 59 one-unit ranges and one twenty-unit range.
    expect(medianRange(candles)).toBeCloseTo(1);
  });
});
