/**
 * Entry tactics for the automatic engine.
 *
 * 1) BAND GUARD — the audit scored 14 612 gate-90 verdicts on the payout only
 *    (85% payout, break-even 54.1%). A move that ends inside the retail spread
 *    is the trade the house keeps, and the windows whose normal candle was
 *    under 3x the spread were the losing ones. The guard holds those windows
 *    and carries an FX fix: a 1-pip pair whose own normal candle is ~1.2 pips
 *    could never clear a flat 3-pip floor, so the floor follows the expiry —
 *    3x the spread at 3 minutes and longer, 2x on a 60 s ticket (measured:
 *    nearly double the windows at +10.1% out-of-sample EV vs +21.4% on a third
 *    of them), and 1x below a minute, where nothing was measured and the only
 *    rule is that the candle must cover the spread. The floor is also capped
 *    at the pair's own 240-bar median (1.5x of it above a minute, 1x at 60 s)
 *    and never drops under one spread. Larger reliefs lose: a
 *    3x-or-big-trigger override made 5m -1.2%, and a 1x-median cap at 5m made
 *    -5.8%, so the 5m rule stays strict.
 *
 * 2) PULLBACK ENTRY — do not chase. A gate-cleared verdict arms a limit 0.5x
 *    the trigger candle's range against the side; the order fills only if
 *    price comes back inside 5 candles, otherwise it is cancelled. Out of
 *    sample (payout-only scoring, band guard) the pullback won 65.6% at 60 s,
 *    60.9% at 180 s, 57.8% at 300 s and 54.6% at 5 min. The longer expiries
 *    kept the direct entry, so the tactic is limited to 60-300 s and the
 *    operator can turn it off.
 *
 * Every value comes from candles the engine already reads. No mock, no random
 * input.
 */
import { getPairConfig } from "@/convex/lib/constants";
import type { Candle } from "./market";
import type { Direction } from "./trading-utils";

/** Pullback depth as a share of the trigger candle's range. */
export const PULLBACK_FRACTION = 0.5;
/** Candles a resting pullback limit waits before it is cancelled. */
export const PULLBACK_WAIT_CANDLES = 5;
/** A normal candle must clear this many spreads for the band guard. */
export const BAND_GUARD_SPREAD_MULT = 3;
/** The floor never sits above this share of the pair's own normal candle. */
export const BAND_LONG_CAP_MULT = 1.5;
/** Candles in the normal-range window. */
export const BAND_WINDOW = 60;
/** Candles in the longer window that defines the pair's own normal level. */
export const BAND_LONG_WINDOW = 240;

/**
 * Expiry-aware spread multiple for the band guard. The horizon audit measured
 * 3x as the best rule at 3 minutes and longer, 2x on a 60 s ticket as the
 * trade-off that nearly doubles the windows while keeping the EV positive, and
 * nothing below a minute — there the fair rule is the spread itself.
 */
export function bandGuardMult(expirySeconds: number): number {
  if (expirySeconds < 60) return 1;
  if (expirySeconds <= 60) return 2;
  return 3;
}

/** Cap the floor at this share of the pair's own 240-bar median. */
export function bandLongCap(expirySeconds: number): number {
  return expirySeconds <= 60 ? 1 : BAND_LONG_CAP_MULT;
}

/** Only the expiries the pullback was measured on (1m, 3m, 5m). */
export function pullbackEligible(expirySeconds: number): boolean {
  return expirySeconds >= 60 && expirySeconds <= 300;
}

/** True when a fresh verdict may arm a pullback limit: the switch is ON and
 *  the expiry was measured. OFF fills at the trigger close everywhere. */
export function pullbackArmed(enabled: boolean, expirySeconds: number): boolean {
  return enabled && pullbackEligible(expirySeconds);
}

/** True when a resting pullback limit may still wait or fill: the switch is
 *  still ON, the pair and timeframe have not changed, and it has not expired. */
export function pullbackStillWanted(p: {
  enabled: boolean;
  samePair: boolean;
  sameTimeframe: boolean;
  expiresAt: number;
  now: number;
}): boolean {
  return p.enabled && p.samePair && p.sameTimeframe && p.now <= p.expiresAt;
}

/** Limit price 0.5x the trigger range back against the side. */
export function pullbackLevel(trigger: Candle, side: Direction): number | null {
  const range = trigger.high - trigger.low;
  if (!(range > 0)) return null;
  return side === "BUY"
    ? trigger.close - PULLBACK_FRACTION * range
    : trigger.close + PULLBACK_FRACTION * range;
}

/** True when a candle traded through the resting limit. */
export function pullbackTouched(level: number, side: Direction, candle: Candle): boolean {
  return side === "BUY" ? candle.low <= level : candle.high >= level;
}

/** Median high-low range of the last `window` candles. */
export function medianRange(candles: Candle[], window = BAND_WINDOW): number {
  const ranges = candles
    .slice(-window)
    .map((c) => c.high - c.low)
    .sort((a, b) => a - b);
  if (ranges.length === 0) return 0;
  return ranges[Math.floor(ranges.length / 2)];
}

export interface BandGuard {
  blocked: boolean;
  /** Median range of the active window. */
  typical: number;
  /** Median range of the longer window — the pair's own normal level. */
  long: number;
  /** Smallest normal candle the guard accepts. */
  floor: number;
}

/**
 * Band guard — holds a trade when the market's normal candle cannot clear the
 * spread with room to spare. The floor is 3x the pair's spread, capped at 1.5x
 * the pair's own normal candle (never under one spread) so a structurally
 * tight pair is not frozen out. A zero spread or an empty history never blocks;
 * a window with candles and no range is the quietest market there is, so it
 * holds.
 */
export function bandGuardCheck(
  candles: Candle[],
  pairId: string,
  expirySeconds = 60,
): BandGuard {
  const spread = getPairConfig(pairId).spread;
  const typical = medianRange(candles);
  const long = medianRange(candles, BAND_LONG_WINDOW);
  const spreadFloor = bandGuardMult(expirySeconds) * spread;
  const floor =
    long > 0
      ? Math.max(spread, Math.min(spreadFloor, bandLongCap(expirySeconds) * long))
      : spreadFloor;
  return {
    blocked: floor > 0 && candles.length > 0 && typical < floor,
    typical,
    long,
    floor,
  };
}
