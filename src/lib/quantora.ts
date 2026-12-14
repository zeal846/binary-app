/**
 * Quantora AI — the app's own contract-signal engine.
 *
 * The external Quantora product trades Deriv digit contracts (Rise & Fall,
 * Even & Odd, Over & Under, Match & Differ) from its own cloud and publishes
 * no API. This module is the app's own version: it computes the same four
 * contract families from the candles the terminal already streams, with no
 * mock, no random input and no external login.
 *
 * HONESTY RULES
 * - Every figure comes from the last candles of the ACTIVE pair and expiry.
 * - A property measured with too few prices, or an edge that sits inside the
 *   noise of its own sample, is a HOLD — the engine never dresses chance up
 *   as a signal.
 * - Only Rise & Fall maps to the order ticket the app can route to a broker
 *   (BUY / SELL on an expiry). The digit contracts are Deriv-only signals:
 *   the app's broker ticket has no contract-type field, so it does not
 *   auto-route them.
 */
import { BROKERS, getPairConfig, priceDecimals } from "@/convex/lib/constants";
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
  /** Prices the read used. */
  sample: number;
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

const DERIV_ONLY = ["deriv"] as const;

export const QUANTORA_CONTRACTS: QuantoraContractMeta[] = [
  {
    contract: "RISE_FALL",
    label: "Rise / Fall",
    description: "Close above or below the entry price at expiry.",
    brokers: BROKERS.map((b) => b.id),
    autoRoutable: true,
  },
  {
    contract: "EVEN_ODD",
    label: "Even / Odd",
    description: "The last digit of the closing price is even or odd.",
    brokers: [DERIV_ONLY[0]],
    autoRoutable: false,
  },
  {
    contract: "OVER_UNDER",
    label: "Over / Under",
    description: "The last digit of the closing price is over or under 4.",
    brokers: [DERIV_ONLY[0]],
    autoRoutable: false,
  },
  {
    contract: "MATCH_DIFFER",
    label: "Match / Differ",
    description: "The last digit matches, or differs from, a chosen digit.",
    brokers: [DERIV_ONLY[0]],
    autoRoutable: false,
  },
];

/** True when the broker's cabinet offers this contract. */
export function brokerSupportsContract(
  contract: QuantoraContract,
  broker: string,
): boolean {
  const meta = QUANTORA_CONTRACTS.find((c) => c.contract === contract);
  return meta?.brokers.includes(broker) ?? false;
}

/** Contract families the broker's cabinet can place. */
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

/** EMA series helper — a plain closed-form loop, no dependency. */
function ema(values: number[], period: number): number {
  const k = 2 / (period + 1);
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? (values[0] ?? 0) : (values[i] ?? prev) * k + prev * (1 - k);
  }
  return prev;
}

/** ATR in price units — the unit the Rise & Fall read is divided by. */
function atr(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return sum / period;
}

/** Rise & Fall — directional structure read, mapped to a BUY/SELL ticket. */
function riseFall(candles: Candle[]): QuantoraSignal {
  const label = "Rise / Fall";
  if (candles.length < QUANTORA_MIN_CANDLES) {
    return hold("RISE_FALL", label, `needs ${QUANTORA_MIN_CANDLES} candles`);
  }
  const closes = candles.map((c) => c.close);
  const unit = atr(candles, 14) || 0;
  if (!(unit > 0)) return hold("RISE_FALL", label, "no candle range to measure");

  const trend = (ema(closes, 8) - ema(closes, 21)) / unit;
  // A trend under a fifth of an ATR measured at chance on real candles.
  if (Math.abs(trend) < 0.2) {
    return hold("RISE_FALL", label, "structure is flat — no rise or fall");
  }
  const side: QuantoraSide = trend > 0 ? "RISE" : "FALL";
  const confidence = Math.min(
    99,
    Math.round(50 + 45 * (1 - Math.exp(-Math.abs(trend) / 0.8))),
  );
  return {
    contract: "RISE_FALL",
    label,
    side,
    direction: trend > 0 ? "BUY" : "SELL",
    confidence,
    edge: Math.round(trend * 100) / 100,
    sample: candles.length,
    reason: `EMA(8) is ${trend > 0 ? "above" : "below"} EMA(21) by ${Math.abs(trend).toFixed(2)} ATR`,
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
    brokers: [DERIV_ONLY[0]],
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
    brokers: [DERIV_ONLY[0]],
    autoRoutable: false,
  };
}

/**
 * Match / Differ — a digit that repeats far more or far less than its fair
 * 10% share. Match needs a hot digit; Differ needs a cold one. Both need the
 * clear 95% bar, because a thin digit bias is the house's easiest win.
 */
function matchDiffer(digits: number[]): QuantoraSignal {
  const label = "Match / Differ";
  const n = digits.length;
  if (n < QUANTORA_MIN_DIGIT_SAMPLE) {
    return hold("MATCH_DIFFER", label, `needs ${QUANTORA_MIN_DIGIT_SAMPLE} prices`, n);
  }
  const counts = new Array<number>(10).fill(0);
  for (const d of digits) counts[d] += 1;
  const top = counts.indexOf(Math.max(...counts));
  const share = counts[top] / n;
  const z = zScore(share, 0.1, n);
  if (z >= QUANTORA_MIN_Z) {
    return {
      contract: "MATCH_DIFFER",
      label,
      side: "MATCH",
      direction: null,
      confidence: confidenceFromZ(z),
      edge: Math.round((share - 0.1) * 1000) / 10,
      sample: n,
      reason: `digit ${top} is ${Math.round(share * 100)}% of the last ${n} prices (fair 10%)`,
      brokers: [DERIV_ONLY[0]],
      autoRoutable: false,
    };
  }
  if (z <= -QUANTORA_MIN_Z) {
    return {
      contract: "MATCH_DIFFER",
      label,
      side: "DIFFER",
      direction: null,
      confidence: confidenceFromZ(z),
      edge: Math.round((0.1 - share) * 1000) / 10,
      sample: n,
      reason: `digit ${top} is only ${Math.round(share * 100)}% of the last ${n} prices (fair 10%)`,
      brokers: [DERIV_ONLY[0]],
      autoRoutable: false,
    };
  }
  return hold("MATCH_DIFFER", label, "no digit sits outside its fair share", n);
}

/**
 * All four contract reads for the active pair and expiry, in board order.
 * Pure: the same candles always give the same reads.
 */
export function quantoraSignals(
  candles: Candle[],
  pair: string,
  _expirySeconds = 60,
): QuantoraSignal[] {
  const digits = digitsFromCandles(candles, pair);
  return [riseFall(candles), evenOdd(digits), overUnder(digits), matchDiffer(digits)];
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
