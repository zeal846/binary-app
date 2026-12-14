/**
 * Quantora AI — the app's own contract-signal engine.
 *
 * It reads four contract families (Rise & Fall, Even & Odd, Over & Under,
 * Match & Differ) from the candles the terminal already streams for the
 * ACTIVE pair and expiry. The engine is broker-neutral: every broker in the
 * app gets the same reads, gates and parameters, with no mock input, no
 * random input, no external account and no external link.
 *
 * HONESTY RULES
 * - Every figure comes from the last candles of the ACTIVE pair and expiry.
 * - A property measured with too few prices, or an edge that sits inside the
 *   noise of its own sample, is a HOLD — the engine never dresses chance up
 *   as a signal.
 * - Only Rise & Fall maps to the order ticket the app can route to a broker
 *   (BUY / SELL on an expiry). The digit contracts have no contract-type
 *   field in that ticket, so they stay signals for every broker and are
 *   never auto-routed.
 */
import { BROKERS, getPairConfig, priceDecimals } from "@/convex/lib/constants";
import { LIVE_QUOTE_STALE_MS } from "./market";
import type { Candle } from "./market";

export type QuantoraContract =
  | "RISE_FALL"
  | "EVEN_ODD"
  | "OVER_UNDER"
  | "MATCH_DIFFER";

export type QuantoraSide =
  | "RISE"
  | "FALL"
  | "EVEN"
  | "ODD"
  | "OVER"
  | "UNDER"
  | "MATCH"
  | "DIFFER"
  | "HOLD";

export interface QuantoraSignal {
  contract: QuantoraContract;
  label: string;
  side: QuantoraSide;
  /** Ticket direction for Rise & Fall; null for the digit contracts. */
  direction: "BUY" | "SELL" | null;
  confidence: number;
  /** Measured difference from the fair share, in percentage points. */
  edge: number;
  /** Prices (digit reads) or same-setup cases (Rise/Fall) the read used. */
  sample: number;
  /** Measured hit rate of the same setup, in percent (Rise/Fall only). */
  winRate?: number;
  /** z of that hit rate against the 85% payout break-even (Rise/Fall only). */
  z?: number;
  reason: string;
  /** Brokers whose cabinet can place this contract. */
  brokers: string[];
  /** True when the app can auto-route this contract as a BUY/SELL ticket. */
  autoRoutable: boolean;
}

export interface QuantoraContractMeta {
  contract: QuantoraContract;
  label: string;
  description: string;
  /** Broker ids that offer the contract. */
  brokers: string[];
  autoRoutable: boolean;
}

/** Prices needed before any digit read is reported. */
export const QUANTORA_MIN_DIGIT_SAMPLE = 60;
/** Prices in the digit window. */
export const QUANTORA_DIGITS_WINDOW = 120;
/** |z| a digit edge must clear before it leaves HOLD (95% two-sided). */
export const QUANTORA_MIN_Z = 1.96;
/** Candles the Rise & Fall read needs. */
export const QUANTORA_MIN_CANDLES = 30;
/**
 * Break-even win rate at the app's 85% payout. A setup measured below this
 * loses money over time, so the engine holds it instead of selling it as an
 * edge.
 */
export const QUANTORA_BREAK_EVEN_SHARE = 1 / 1.85;
/** Same-setup outcomes the Rise & Fall read needs before it reports. */
export const QUANTORA_MIN_SETUP_SAMPLE = 20;
/** z a measured setup must clear against break-even before it may enter. */
export const QUANTORA_MIN_SETUP_Z = 1;

/**
 * Brokers whose terminal shows this read. The engine reads the active pair,
 * not a broker cabinet, so every broker gets all four reads.
 */
const ALL_BROKERS = BROKERS.map((b) => b.id);

export const QUANTORA_CONTRACTS: QuantoraContractMeta[] = [
  {
    contract: "RISE_FALL",
    label: "Rise / Fall",
    description: "Close above or below the entry price at expiry.",
    brokers: ALL_BROKERS,
    autoRoutable: true,
  },
  {
    contract: "EVEN_ODD",
    label: "Even / Odd",
    description: "The last digit of the closing price is even or odd.",
    brokers: ALL_BROKERS,
    autoRoutable: false,
  },
  {
    contract: "OVER_UNDER",
    label: "Over / Under",
    description: "The last digit of the closing price is over or under 4.",
    brokers: ALL_BROKERS,
    autoRoutable: false,
  },
  {
    contract: "MATCH_DIFFER",
    label: "Match / Differ",
    description: "The last digit matches, or differs from, a chosen digit.",
    brokers: ALL_BROKERS,
    autoRoutable: false,
  },
];

/** True when the broker's terminal shows this read — every broker does. */
export function brokerSupportsContract(
  contract: QuantoraContract,
  broker: string,
): boolean {
  const meta = QUANTORA_CONTRACTS.find((c) => c.contract === contract);
  return meta?.brokers.includes(broker) ?? false;
}

/** Contract families the engine reads for the broker — all four, every broker. */
export function contractsForBroker(broker: string): QuantoraContract[] {
  return QUANTORA_CONTRACTS.filter((c) => c.brokers.includes(broker)).map(
    (c) => c.contract,
  );
}

/** Normal-approximation z score of a measured share versus a fair share. */
function zScore(share: number, fair: number, sample: number): number {
  if (sample <= 0) return 0;
  const se = Math.sqrt((fair * (1 - fair)) / sample);
  if (se === 0) return 0;
  return (share - fair) / se;
}

/** Map |z| to a 50–99 confidence — no clean edge means no high number. */
function confidenceFromZ(z: number): number {
  const size = Math.abs(z);
  return Math.min(99, Math.round(50 + 49 * (1 - Math.exp(-size / 2.2))));
}

/**
 * Last decimal digit of every close, at the precision the quote actually
 * carries.
 *
 * The spread says 5 decimals for a 1-pip pair, but a public FX quote often
 * carries only 4 — reading the empty 5th place would make every price end in
 * 0 and fake a 100% EVEN. So the window steps down from the spread precision
 * to the highest place where the digits still vary. A window with no varying
 * digit carries no digit signal and returns an empty sample, which holds the
 * digit contracts instead of inventing one.
 */
export function digitsFromCandles(
  candles: Candle[],
  pair: string,
  window = QUANTORA_DIGITS_WINDOW,
): number[] {
  const closes = candles.slice(-window).map((c) => c.close);
  if (closes.length === 0) return [];
  const top = priceDecimals(getPairConfig(pair).spread);
  for (let dp = top; dp >= 1; dp--) {
    const f = 10 ** dp;
    const digits = closes.map((c) => Math.abs(Math.round(c * f)) % 10);
    if (new Set(digits).size > 1) return digits;
  }
  return [];
}

const hold = (
  contract: QuantoraContract,
  label: string,
  reason: string,
  sample = 0,
): QuantoraSignal => {
  const meta = QUANTORA_CONTRACTS.find((c) => c.contract === contract);
  return {
    contract,
    label,
    side: "HOLD",
    direction: null,
    confidence: 0,
    edge: 0,
    sample,
    reason,
    brokers: meta?.brokers ?? [],
    autoRoutable: meta?.autoRoutable ?? false,
  };
};

/** EMA series — a plain closed-form loop, no dependency. */
function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? (values[0] ?? 0) : (values[i] ?? prev) * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** True range of every candle, so a past setup is read with its own range. */
function trueRanges(candles: Candle[]): number[] {
  return candles.map((c, i) => {
    const p = candles[i - 1];
    if (!p) return c.high - c.low;
    return Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
  });
}

/** ATR at every index — the unit the trend read is divided by. */
function atrSeries(candles: Candle[], period = 14): number[] {
  const tr = trueRanges(candles);
  const out = new Array<number>(candles.length).fill(0);
  let sum = 0;
  for (let i = 0; i < tr.length; i++) {
    sum += tr[i];
    if (i >= period) sum -= tr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Median spacing of the candle timestamps, in seconds. */
function candleSeconds(candles: Candle[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const gap = candles[i].time - candles[i - 1].time;
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)] / 1000;
}

/** Shared reason when the live quote has stopped, so no read fakes a price. */
function staleReason(ageMs: number): string {
  return `live quote is ${Math.round(ageMs / 1000)}s old — the engine does not read a stale price`;
}

export interface QuantoraSetupRead {
  direction: "BUY" | "SELL";
  wins: number;
  sample: number;
  /** Share of the same setup that closed in its direction, 0–1. */
  share: number;
  /** z of that share against the 85%-payout break-even. */
  z: number;
}

/**
 * Walk the current setup back over the candle window and count how often it
 * actually closed in its own direction, one expiry later.
 *
 * "Same setup" means the EMA(8)/EMA(21) gap at that candle pointed the same
 * way and carried at least the same 0.2-ATR strength. A close must beat the
 * entry price in that direction; a close that is level or against it counts
 * as a loss, because that is what a binary ticket pays.
 *
 * This is the honest strength figure: it comes from what the pair did, not
 * from how steep the moving averages look. Null when the window is too short,
 * flat, or has no ranging history to measure.
 */
export function measureRiseFallSetup(
  candles: Candle[],
  _pair: string,
  expirySeconds = 60,
): QuantoraSetupRead | null {
  if (candles.length < QUANTORA_MIN_CANDLES) return null;
  const closes = candles.map((c) => c.close);
  const fast = emaSeries(closes, 8);
  const slow = emaSeries(closes, 21);
  const ranges = atrSeries(candles, 14);
  const last = candles.length - 1;
  const unit = ranges[last];
  if (!(unit > 0)) return null;
  const trendNow = (fast[last] - slow[last]) / unit;
  // A trend under a fifth of an ATR measured at chance on real candles.
  if (Math.abs(trendNow) < 0.2) return null;
  const buy = trendNow > 0;
  // How many candles one expiry spans; clamp so the read stays measurable.
  const seconds = candleSeconds(candles);
  const horizon = Math.min(
    5,
    Math.max(1, seconds > 0 ? Math.round(expirySeconds / seconds) : 1),
  );
  let wins = 0;
  let sample = 0;
  for (let i = 21; i + horizon <= last; i++) {
    const u = ranges[i];
    if (!(u > 0)) continue;
    const t = (fast[i] - slow[i]) / u;
    if (Math.abs(t) < 0.2 || (t > 0) !== buy) continue;
    const move = closes[i + horizon] - closes[i];
    sample += 1;
    if (buy ? move > 0 : move < 0) wins += 1;
  }
  const share = sample > 0 ? wins / sample : 0;
  return {
    direction: buy ? "BUY" : "SELL",
    wins,
    sample,
    share,
    z: zScore(share, QUANTORA_BREAK_EVEN_SHARE, sample),
  };
}

/**
 * Rise & Fall — a directional structure read, mapped to a BUY/SELL ticket.
 *
 * The direction comes from the EMA structure; the strength comes from the
 * measured hit rate of that SAME setup on the same candles. A read whose
 * measured hit rate sits under the payout break-even, or whose edge sits
 * inside the noise of its own sample, is a HOLD — the engine never dresses a
 * coin flip up as a BUY or a SELL.
 */
function riseFall(
  candles: Candle[],
  pair: string,
  expirySeconds: number,
  quoteAgeMs?: number,
): QuantoraSignal {
  const label = "Rise / Fall";
  if (candles.length < QUANTORA_MIN_CANDLES) {
    return hold("RISE_FALL", label, `needs ${QUANTORA_MIN_CANDLES} candles`);
  }
  if (quoteAgeMs != null && quoteAgeMs > LIVE_QUOTE_STALE_MS) {
    return hold("RISE_FALL", label, staleReason(quoteAgeMs), candles.length);
  }
  const read = measureRiseFallSetup(candles, pair, expirySeconds);
  if (!read) {
    return hold(
      "RISE_FALL",
      label,
      "structure is flat — no rise or fall",
      candles.length,
    );
  }
  if (read.sample < QUANTORA_MIN_SETUP_SAMPLE) {
    return hold(
      "RISE_FALL",
      label,
      `needs ${QUANTORA_MIN_SETUP_SAMPLE} similar setups (${read.sample} so far)`,
      read.sample,
    );
  }
  const hit = Math.round(read.share * 100);
  if (read.share <= QUANTORA_BREAK_EVEN_SHARE || read.z < QUANTORA_MIN_SETUP_Z) {
    return hold(
      "RISE_FALL",
      label,
      `this setup closed ${hit}% right in ${read.sample} cases — under the ${Math.round(QUANTORA_BREAK_EVEN_SHARE * 100)}% break-even bar`,
      read.sample,
    );
  }
  const side: QuantoraSide = read.direction === "BUY" ? "RISE" : "FALL";
  return {
    contract: "RISE_FALL",
    label,
    side,
    direction: read.direction,
    confidence: confidenceFromZ(read.z),
    edge: Math.round((read.share - QUANTORA_BREAK_EVEN_SHARE) * 1000) / 10,
    sample: read.sample,
    winRate: Math.round(read.share * 1000) / 10,
    z: Math.round(read.z * 100) / 100,
    reason: `${hit}% of ${read.sample} similar setups closed ${read.direction === "BUY" ? "up" : "down"} past the entry`,
    brokers: BROKERS.map((b) => b.id),
    autoRoutable: true,
  };
}

/** Even / Odd — parity share of the last digits. */
function evenOdd(digits: number[]): QuantoraSignal {
  const label = "Even / Odd";
  const n = digits.length;
  if (n < QUANTORA_MIN_DIGIT_SAMPLE) {
    return hold("EVEN_ODD", label, `needs ${QUANTORA_MIN_DIGIT_SAMPLE} prices`, n);
  }
  const even = digits.filter((d) => d % 2 === 0).length;
  const share = even / n;
  const z = zScore(share, 0.5, n);
  if (Math.abs(z) < QUANTORA_MIN_Z) {
    return hold("EVEN_ODD", label, `parity is inside the noise (${Math.round(share * 100)}% even)`, n);
  }
  return {
    contract: "EVEN_ODD",
    label,
    side: share > 0.5 ? "EVEN" : "ODD",
    direction: null,
    confidence: confidenceFromZ(z),
    edge: Math.round((share - 0.5) * 1000) / 10,
    sample: n,
    reason: `${Math.round(share * 100)}% of the last ${n} prices end ${share > 0.5 ? "even" : "odd"}`,
    brokers: ALL_BROKERS,
    autoRoutable: false,
  };
}

/** Over / Under — share of digits 5–9 against the fair 50%. */
function overUnder(digits: number[]): QuantoraSignal {
  const label = "Over / Under";
  const n = digits.length;
  if (n < QUANTORA_MIN_DIGIT_SAMPLE) {
    return hold("OVER_UNDER", label, `needs ${QUANTORA_MIN_DIGIT_SAMPLE} prices`, n);
  }
  const over = digits.filter((d) => d >= 5).length;
  const share = over / n;
  const z = zScore(share, 0.5, n);
  if (Math.abs(z) < QUANTORA_MIN_Z) {
    return hold("OVER_UNDER", label, `digit mix is inside the noise (${Math.round(share * 100)}% over 4)`, n);
  }
  return {
    contract: "OVER_UNDER",
    label,
    side: share > 0.5 ? "OVER" : "UNDER",
    direction: null,
    confidence: confidenceFromZ(z),
    edge: Math.round((share - 0.5) * 1000) / 10,
    sample: n,
    reason: `${Math.round(share * 100)}% of the last ${n} closing digits are ${share > 0.5 ? "5–9" : "0–4"}`,
    brokers: ALL_BROKERS,
    autoRoutable: false,
  };
}

/**
 * Match / Differ — a digit that repeats far more or far less than its fair
 * 10% share. Match needs a hot digit; Differ needs a cold one. Both need the
 * clear 95% bar, because a thin digit bias is the house's easiest win.
 */
/** Digit counts 0–9 for one window. */
function countDigits(digits: number[]): number[] {
  const counts = new Array<number>(10).fill(0);
  for (const d of digits) counts[d] += 1;
  return counts;
}

function matchDiffer(digits: number[]): QuantoraSignal {
  const label = "Match / Differ";
  const n = digits.length;
  if (n < QUANTORA_MIN_DIGIT_SAMPLE) {
    return hold("MATCH_DIFFER", label, `needs ${QUANTORA_MIN_DIGIT_SAMPLE} prices`, n);
  }
  const counts = new Array<number>(10).fill(0);
  for (const d of digits) counts[d] += 1;
  // Ten digits compete for the hottest and the coldest place, so one lucky
  // half-window can fake a bias. The winning digit must sit on the same side
  // of its fair 10% share in BOTH halves of the window, then clear the 95%
  // bar on the full sample.
  const half = Math.floor(n / 2);
  const firstHalf = countDigits(digits.slice(0, half));
  const secondHalf = countDigits(digits.slice(half));
  const top = counts.indexOf(Math.max(...counts));
  const share = counts[top] / n;
  const z = zScore(share, 0.1, n);
  const topSteady =
    firstHalf[top] / half > 0.1 && secondHalf[top] / (n - half) > 0.1;
  if (z >= QUANTORA_MIN_Z && topSteady) {
    return {
      contract: "MATCH_DIFFER",
      label,
      side: "MATCH",
      direction: null,
      confidence: confidenceFromZ(z),
      edge: Math.round((share - 0.1) * 1000) / 10,
      sample: n,
      reason: `digit ${top} is ${Math.round(share * 100)}% of the last ${n} prices (fair 10%), hot in both halves`,
      brokers: ALL_BROKERS,
      autoRoutable: false,
    };
  }
  const cold = counts.indexOf(Math.min(...counts));
  const coldShare = counts[cold] / n;
  const coldZ = zScore(coldShare, 0.1, n);
  const coldSteady =
    firstHalf[cold] / half < 0.1 && secondHalf[cold] / (n - half) < 0.1;
  if (coldZ <= -QUANTORA_MIN_Z && coldSteady) {
    return {
      contract: "MATCH_DIFFER",
      label,
      side: "DIFFER",
      direction: null,
      confidence: confidenceFromZ(coldZ),
      edge: Math.round((0.1 - coldShare) * 1000) / 10,
      sample: n,
      reason: `digit ${cold} is only ${Math.round(coldShare * 100)}% of the last ${n} prices (fair 10%), cold in both halves`,
      brokers: ALL_BROKERS,
      autoRoutable: false,
    };
  }
  return hold("MATCH_DIFFER", label, "no digit sits outside its fair share", n);
}

/**
 * All four contract reads for the active pair and expiry, in board order.
 * Pure: the same candles and quote age always give the same reads.
 *
 * `quoteAgeMs` is the age of the newest real quote on a live feed. A stale
 * quote freezes the candles, so every read is a HOLD — the engine never
 * reports a signal, or places one, from a price that stopped updating.
 */
export function quantoraSignals(
  candles: Candle[],
  pair: string,
  expirySeconds = 60,
  quoteAgeMs?: number,
): QuantoraSignal[] {
  if (quoteAgeMs != null && quoteAgeMs > LIVE_QUOTE_STALE_MS) {
    const reason = staleReason(quoteAgeMs);
    return [
      hold("RISE_FALL", "Rise / Fall", reason, candles.length),
      hold("EVEN_ODD", "Even / Odd", reason),
      hold("OVER_UNDER", "Over / Under", reason),
      hold("MATCH_DIFFER", "Match / Differ", reason),
    ];
  }
  const digits = digitsFromCandles(candles, pair);
  return [
    riseFall(candles, pair, expirySeconds, quoteAgeMs),
    evenOdd(digits),
    overUnder(digits),
    matchDiffer(digits),
  ];
}

/**
 * The one signal the auto engine may route: Rise & Fall, because it is the
 * only family the app's broker ticket can express. Null when it is a HOLD.
 */
export function quantoraAutoSignal(
  signals: QuantoraSignal[],
): QuantoraSignal | null {
  const s = signals.find((x) => x.contract === "RISE_FALL");
  return s && s.direction != null ? s : null;
}
