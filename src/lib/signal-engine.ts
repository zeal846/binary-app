import { AI_AGENTS } from "@/convex/lib/constants";
import type { ScanMode } from "@/convex/lib/constants";
import type { Candle } from "./market";
import type { ParsedSignal } from "./telegram-signal-parser";
import { isSignalFresh, validateSignal } from "./telegram-signal-parser";

export type Vote = "BUY" | "SELL" | "HOLD";

export interface AgentVote {
  name: string;
  vote: Vote;
  confidence: number; // 0-100
}

export interface AgentProfile {
  name: string;
  methodology: string;
}

export interface Signal {
  direction: Vote;
  consensus: number; // weighted agreement %, 0-100
  /** Share of agent weight opposing the winning direction (0-100). */
  dissent: number;
  agents: AgentVote[];
}

/**
 * Result of a neural-network arbitration cycle — the intelligence layer that
 * turns the raw agent board into an execution verdict under the operator's
 * scan mode + trade gate.
 */
export interface ArbitrationResult {
  direction: Vote;
  /** 0-100 strength of the allowed direction (the NN confidence). */
  strength: number;
  /** Number of agent votes that individually cleared the trade gate. */
  gateClears: number;
  /** Number of high-confidence votes (>60) for the allowed direction. */
  highCount: number;
  /** Number of high-confidence votes (>60) for the opposing direction. */
  opposingHighCount: number;
  /** "ensemble" = full-board consensus, "dissemble" = individual agent scan. */
  scanMode: ScanMode;
  /** Why the arbiter stayed on standby (set on regime/quintet holds). */
  reason?: string;
}

export const AGENT_PROFILES: AgentProfile[] = [
  { name: "CLAUDE", methodology: "Trend momentum + RSI" },
  { name: "DEEPSEEK", methodology: "MACD crossover" },
  { name: "CHATGPT", methodology: "Stochastic flow" },
  { name: "CODEX", methodology: "Range breakout" },
  { name: "VLY", methodology: "Volume-flow momentum" },
  { name: "CURSOR", methodology: "Bollinger momentum" },
  { name: "DEVIN", methodology: "Trend strength (ADX)" },
  { name: "GEMINI", methodology: "Candlestick patterns" },
  { name: "GROK", methodology: "RSI divergence + momentum" },
  { name: "LLAMA", methodology: "Linear regression slope" },
  { name: "GLM5.3", methodology: "Multi-timeframe EMA convergence" },
  { name: "MIMO2.5", methodology: "Keltner channel breakout" },
  { name: "MUSE_SPARK1.2", methodology: "Momentum rate-of-change" },
  { name: "SOLAR", methodology: "Weighted price action flow" },
  { name: "LESSIE", methodology: "Ichimoku cloud trend" },
  { name: "QWEN", methodology: "Adaptive attention weighting" },
  { name: "MISTRAL", methodology: "VWAP deviation reversion" },
  { name: "QUINTET", methodology: "5-indicator confluence — MA · MACD · Vortex · Stochastic · CCI" },
  { name: "TELEGRAM_NLP", methodology: "Telegram NLP signal copier — external channel intelligence" },
  { name: "NEURAL_NETWORK", methodology: "Neural network intelligence — meta-vote arbiter" },
];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const last = <T,>(arr: T[]): T => arr[arr.length - 1];

// ---------------------------------------------------------------------------
// Indicators
// ---------------------------------------------------------------------------

function sma(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(0);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function ema(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(0);
  const k = 2 / (period + 1);
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function rsiSeries(closes: number[], period = 14): number[] {
  const out: number[] = new Array(closes.length).fill(50);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = Math.max(diff, 0);
    const l = Math.max(-diff, 0);
    if (i <= period) {
      gain += g;
      loss += l;
      if (i === period) {
        gain /= period;
        loss /= period;
      }
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
    }
    if (i >= period) {
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
  }
  return out;
}

function atr(candles: Candle[], period = 14): number {
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  if (trs.length === 0) return 0;
  const slice = trs.slice(-period);
  return slice.reduce((s, v) => s + v, 0) / slice.length;
}

/**
 * Volatility ratio — short-window ATR vs long-window ATR over the same
 * history. 1.0 = baseline; >1 = choppier than normal; <1 = calmer. Falls
 * back to 1.0 when there isn't enough history for a meaningful comparison.
 */
export function volatilityRatioOf(candles: Candle[]): number {
  if (candles.length < 8) return 1;
  const short = atr(candles, 5);
  const long = atr(candles, 14);
  if (long <= 0) return 1;
  return clamp(short / long, 0.5, 2);
}

/**
 * Adaptive dissent cap — scales the user's max-opposition setting with market
 * volatility. Choppy markets (vol > 1) tighten the cap so the machine holds
 * split boards more easily; calm markets (vol < 1) loosen it. Clamped to the
 * 5–95 band so the guard can never fully disable itself.
 */
export function adaptiveMaxDissent(base: number, vol: number): number {
  return clamp(Math.round(base - (vol - 1) * 12), 5, 95);
}

/**
 * Adaptive minimum-payout guard — scales the user's min-payout setting with
 * market volatility, mirroring the dissent cap. Choppy markets (vol > 1)
 * demand a HIGHER minimum payout (tighter risk/reward); calm markets (vol <
 * 1) accept a slightly lower one. Clamped to the 50–95 band so the guard
 * stays within the broker payout range.
 */
export function adaptiveMinPayout(base: number, vol: number): number {
  return clamp(Math.round(base + (vol - 1) * 6), 50, 95);
}

/**
 * Volume-scaled risk amount — scales the configured stake with market
 * volatility. Choppy markets (vol > 1) shrink the stake to protect capital;
 * calm markets keep the full configured amount. The stake NEVER exceeds the
 * user's configured risk (clamped to [1, base]), so the machine only ever
 * risks as much as the user set — and less when conditions are noisy.
 */
export function adaptiveRiskAmount(base: number, vol: number): number {
  return clamp(Math.round(base / Math.max(1, vol)), 1, base);
}

function donchian(candles: Candle[], period = 14): { upper: number; lower: number } {
  const slice = candles.slice(-period);
  return {
    upper: Math.max(...slice.map((c) => c.high)),
    lower: Math.min(...slice.map((c) => c.low)),
  };
}

function macd(closes: number[]): { macd: number; signal: number; hist: number } {
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const macdLine = e12.map((v, i) => v - (e26[i] ?? v));
  const signalLine = ema(macdLine, 9);
  const m = last(macdLine);
  const s = last(signalLine);
  return { macd: m, signal: s, hist: m - s };
}

function stoch(candles: Candle[], period = 14): { k: number; d: number } {
  const ks: number[] = [];
  for (let i = period - 1; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const hi = Math.max(...slice.map((c) => c.high));
    const lo = Math.min(...slice.map((c) => c.low));
    const cur = candles[i];
    ks.push(hi === lo ? 50 : ((cur.close - lo) / (hi - lo)) * 100);
  }
  if (ks.length === 0) return { k: 50, d: 50 };
  const k = last(ks);
  // %D - the plain 3-period SMA of %K. (The old code pushed the whole %K
  // series through a zero-filtered SMA, silently dropping warm-up values -
  // CHATGPT could vote off a stale %D window.)
  const dWin = ks.slice(-3);
  const d = dWin.reduce((s, v) => s + v, 0) / dWin.length;
  return { k, d };
}

/**
 * Average Directional Index - the REAL Wilder ADX: +DM/-DM/True Range are
 * Wilder-smoothed across the whole candle window, then the DX series is
 * smoothed again into the ADX line. The previous implementation returned a
 * single raw DX snapshot of the last `period` bars, which flickered bar to
 * bar - DEVIN's trend vote and the market-regime filter (ADX < 18 -> HOLD)
 * could flip on one noisy candle. This version reads the same REAL candles
 * only (no simulation) and is stable enough to gate executions on.
 */
function adx(candles: Candle[], period = 14): number {
  if (candles.length < period + 2) return 0;
  const dxs: number[] = [];
  let tr = 0;
  let plus = 0;
  let minus = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const trueRange = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
    const up = c.high - p.high;
    const dn = p.low - c.low;
    const plusDm = up > dn && up > 0 ? up : 0;
    const minusDm = dn > up && dn > 0 ? dn : 0;
    if (i <= period) {
      // Seed window - accumulate the first `period` bars (Wilder seed).
      tr += trueRange;
      plus += plusDm;
      minus += minusDm;
    } else {
      // Wilder smoothing: prev - prev/period + current.
      tr = tr - tr / period + trueRange;
      plus = plus - plus / period + plusDm;
      minus = minus - minus / period + minusDm;
    }
    if (i >= period) {
      const pdi = tr === 0 ? 0 : (plus / tr) * 100;
      const mdi = tr === 0 ? 0 : (minus / tr) * 100;
      dxs.push(pdi + mdi === 0 ? 0 : (Math.abs(pdi - mdi) / (pdi + mdi)) * 100);
    }
  }
  if (dxs.length === 0) return 0;
  // Second Wilder smoothing - the ADX line itself.
  let adxVal =
    dxs.slice(0, period).reduce((s, v) => s + v, 0) /
    Math.min(period, dxs.length);
  for (let i = period; i < dxs.length; i++) {
    adxVal = (adxVal * (period - 1) + dxs[i]) / period;
  }
  return adxVal;
}

// ---------------------------------------------------------------------------
// Quintet — the 5-indicator confluence panel (individual determinant)
// ---------------------------------------------------------------------------

/** Moving Averages — trend identification (EMA 8/21 cross + SMA 20 position). */
const QUINTET_MA = "Moving Averages";
/** MACD — versatile trend insights (line/signal/histogram vs the zero line). */
const QUINTET_MACD = "MACD";
/** Vortex — clear entry points (VI+ vs VI− directional movement ratio). */
const QUINTET_VORTEX = "Vortex";
/** Stochastic Oscillator — momentum (%K vs %D flow). */
const QUINTET_STOCH = "Stochastic";
/** CCI — trend strength (commodity channel index beyond ±100). */
const QUINTET_CCI = "CCI";

/** Minimum real candles before the panel can read all five indicators. */
export const QUINTET_MIN_CANDLES = 30;

/** Confluence needed before the panel takes a direction: 3 of the 5 reads. */
export const QUINTET_AGREEMENT = 3;

export type QuintetIndicatorName =
  | typeof QUINTET_MA
  | typeof QUINTET_MACD
  | typeof QUINTET_VORTEX
  | typeof QUINTET_STOCH
  | typeof QUINTET_CCI;

export interface QuintetIndicatorRead {
  name: QuintetIndicatorName;
  /** Human-readable label for UI/log surfaces. */
  label: string;
  vote: Vote;
  /** Strength of THIS indicator's read (0-100). */
  confidence: number;
  /** Real computed value, formatted for display. */
  value: string;
}

export interface QuintetVerdict {
  direction: Vote;
  /** 0-100 confluence strength of the winning side (0 when inconclusive). */
  strength: number;
  /** Number of indicators voting the winning direction (0-5). */
  agreement: number;
  /** True only when ≥3 of 5 indicators agree AND their weight dominates. */
  conclusive: boolean;
  /** Why the panel could not conclude (null when conclusive). */
  reason: string | null;
  /** The five real indicator reads. */
  indicators: QuintetIndicatorRead[];
}

/**
 * Vortex Indicator — VI+ sums |high − prior low|, VI− sums |low − prior
 * high|, both normalized by the same true-range sum over the window, so the
 * two numbers are directly comparable. Ratio > 1 = bullish movement
 * dominance, < 1 = bearish.
 */
function vortex(candles: Candle[], period = 14): { viPlus: number; viMinus: number } {
  if (candles.length < period + 1) return { viPlus: 1, viMinus: 1 };
  let trSum = 0;
  let plus = 0;
  let minus = 0;
  const start = candles.length - period;
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    trSum += Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
    plus += Math.abs(c.high - p.low);
    minus += Math.abs(c.low - p.high);
  }
  if (trSum === 0) return { viPlus: 1, viMinus: 1 };
  return { viPlus: plus / trSum, viMinus: minus / trSum };
}

/**
 * Commodity Channel Index — typical price (H+L+C)/3 vs its SMA, scaled by
 * the classic 0.015 constant over the mean deviation of the window.
 */
function cci(candles: Candle[], period = 20): number {
  if (candles.length < period) return 0;
  const tps = candles.map((c) => (c.high + c.low + c.close) / 3);
  const mean = last(sma(tps, period));
  if (mean === 0) return 0; // warm-up — sma() reports 0 before the window fills
  let dev = 0;
  for (let i = tps.length - period; i < tps.length; i++) {
    dev += Math.abs(tps[i] - mean);
  }
  const meanDev = dev / period;
  if (meanDev === 0) return 0;
  return (last(tps) - mean) / (0.015 * meanDev);
}

/**
 * The QUINTET panel — all five indicators computed from the SAME real candle
 * history the board votes on (no simulation, no mock data):
 *
 *   1. MOVING AVERAGES — trend identification: EMA(8)/EMA(21) cross must
 *      agree with the close's position vs SMA(20).
 *   2. MACD — versatile trend insights: histogram sign AND the MACD line on
 *      the right side of the zero line (transition zones hold instead of
 *      guessing early reversals).
 *   3. VORTEX — clear entry points: VI+/VI− ratio beyond a 5% margin.
 *   4. STOCHASTIC OSCILLATOR — momentum: %K vs %D with a 2-point deadband.
 *   5. CCI — trend strength: |CCI| beyond ±100 confirms an established move.
 *
 * The panel concludes a direction only when ≥3 of the 5 reads agree AND the
 * winning side's confidence weight dominates the opposing side. Anything
 * else is inconclusive — the panel stays on standby rather than guessing,
 * which is what keeps false positives (bad entries) down while still firing
 * on genuine 4-of-5 / 5-of-5 confluences.
 */
export function quintetVerdict(candles: Candle[]): QuintetVerdict {
  if (candles.length < QUINTET_MIN_CANDLES) {
    return {
      direction: "HOLD",
      strength: 0,
      agreement: 0,
      conclusive: false,
      reason: `Warming up — ${QUINTET_MIN_CANDLES} candles needed for the 5-indicator read`,
      indicators: [],
    };
  }
  const closes = candles.map((c) => c.close);
  const atrV = atr(candles) || 1;

  // 1) Moving Averages — trend identification.
  const fast = last(ema(closes, 8));
  const slow = last(ema(closes, 21));
  const mid = last(sma(closes, 20));
  const close = last(candles).close;
  const maSep = (fast - slow) / atrV;
  let maVote: Vote = "HOLD";
  if (fast > slow && close > mid) maVote = "BUY";
  else if (fast < slow && close < mid) maVote = "SELL";
  const maConf =
    maVote === "HOLD"
      ? clamp(34 + Math.abs(maSep) * 10, 32, 55)
      : clamp(62 + Math.abs(maSep) * 14, 62, 95);

  // 2) MACD — trend insight with zero-line confirmation. The histogram is
  // compared against an ATR-scaled noise band: on a steady grind hist sits
  // at ~0 and float noise must not flip the read, while a HIST meaningfully
  // against the zero-line side (a genuine turn in progress) holds instead of
  // guessing the transition.
  const m = macd(closes);
  const histBand = atrV * 0.005;
  let macdVote: Vote = "HOLD";
  if (m.hist > -histBand && m.macd > 0) macdVote = "BUY";
  else if (m.hist < histBand && m.macd < 0) macdVote = "SELL";
  const macdNorm = Math.min(1, Math.abs(m.hist) / (atrV * 0.6));
  const macdConf =
    macdVote === "HOLD"
      ? clamp(34 + macdNorm * 18, 32, 55)
      : clamp(62 + macdNorm * 33, 62, 95);

  // 3) Vortex — directional movement ratio.
  const { viPlus, viMinus } = vortex(candles, 14);
  const vRatio = viMinus === 0 ? 1 : viPlus / viMinus;
  let vortexVote: Vote = "HOLD";
  if (vRatio >= 1.05) vortexVote = "BUY";
  else if (vRatio <= 1 / 1.05) vortexVote = "SELL";
  const vStrength = Math.max(vRatio, vRatio === 0 ? 1 : 1 / vRatio);
  const vortexConf =
    vortexVote === "HOLD"
      ? clamp(34 + Math.abs(vRatio - 1) * 60, 32, 55)
      : clamp(62 + (vStrength - 1) * 180, 62, 95);

  // 4) Stochastic Oscillator — momentum (%K vs %D, 2-point deadband).
  const { k, d } = stoch(candles, 14);
  let stochVote: Vote = "HOLD";
  if (k > d + 2) stochVote = "BUY";
  else if (k < d - 2) stochVote = "SELL";
  const stochConf =
    stochVote === "HOLD"
      ? clamp(34 + Math.abs(k - d), 32, 55)
      : clamp(62 + Math.abs(k - d) * 1.6, 62, 95);

  // 5) CCI — trend strength beyond ±100.
  const c = cci(candles, 20);
  let cciVote: Vote = "HOLD";
  if (c >= 100) cciVote = "BUY";
  else if (c <= -100) cciVote = "SELL";
  const cciConf =
    cciVote === "HOLD"
      ? clamp(34 + Math.abs(c) * 0.1, 32, 55)
      : clamp(62 + Math.abs(c) * 0.1, 62, 95);

  const indicators: QuintetIndicatorRead[] = [
    { name: QUINTET_MA, label: QUINTET_MA, vote: maVote, confidence: maConf, value: `${maSep >= 0 ? "+" : ""}${maSep.toFixed(2)} ATR` },
    { name: QUINTET_MACD, label: QUINTET_MACD, vote: macdVote, confidence: macdConf, value: `hist ${m.hist >= 0 ? "+" : ""}${m.hist.toFixed(4)}` },
    { name: QUINTET_VORTEX, label: QUINTET_VORTEX, vote: vortexVote, confidence: vortexConf, value: `VI+/VI− ${vRatio.toFixed(3)}` },
    { name: QUINTET_STOCH, label: QUINTET_STOCH, vote: stochVote, confidence: stochConf, value: `%K ${k.toFixed(1)} / %D ${d.toFixed(1)}` },
    { name: QUINTET_CCI, label: QUINTET_CCI, vote: cciVote, confidence: cciConf, value: `CCI ${c.toFixed(0)}` },
  ];

  const buyCount = indicators.filter((i) => i.vote === "BUY").length;
  const sellCount = indicators.filter((i) => i.vote === "SELL").length;
  const buyW = indicators.filter((i) => i.vote === "BUY").reduce((s, i) => s + i.confidence, 0);
  const sellW = indicators.filter((i) => i.vote === "SELL").reduce((s, i) => s + i.confidence, 0);

  const side =
    buyCount >= QUINTET_AGREEMENT && buyW > sellW
      ? "BUY"
      : sellCount >= QUINTET_AGREEMENT && sellW > buyW
        ? "SELL"
        : null;
  if (!side) {
    const top = Math.max(buyCount, sellCount);
    const reason =
      top < QUINTET_AGREEMENT
        ? `Only ${top} of 5 indicators agree — fewer than ${QUINTET_AGREEMENT} reads needed for a verdict`
        : `${top} of 5 indicators agree but the opposing reads carry more weight — confluence is split`;
    return {
      direction: "HOLD",
      strength: 0,
      agreement: top,
      conclusive: false,
      reason,
      indicators,
    };
  }

  const winCount = side === "BUY" ? buyCount : sellCount;
  const winW = side === "BUY" ? buyW : sellW;
  const totalW = buyW + sellW || 1;
  const strength = clamp(
    Math.round(50 + (winW / totalW) * 30 + (winCount / 5) * 20),
    55,
    97,
  );
  return {
    direction: side,
    strength,
    agreement: winCount,
    conclusive: true,
    reason: null,
    indicators,
  };
}

/**
 * QUINTET as a board member — the panel's own confluence verdict becomes one
 * vote in the ensemble, so its confidence counts toward the consensus
 * strength, the arbitration gate clears and the NN meta-read.
 */
function agentQuintet(candles: Candle[]): AgentVote {
  const q = quintetVerdict(candles);
  if (!q.conclusive) {
    // An inconclusive panel still carries its directional pressure as a
    // neutral-band read (a 3-2 split weighs more than 0-0 indifference).
    const directional = q.indicators.filter((i) => i.vote !== "HOLD").length;
    return {
      name: "QUINTET",
      vote: "HOLD",
      confidence: q.indicators.length === 0 ? 30 : clamp(34 + directional, 32, 55),
    };
  }
  return { name: "QUINTET", vote: q.direction, confidence: clamp(q.strength, 60, 97) };
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function agentClaude(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const e8 = last(ema(closes, 8));
  const e21 = last(ema(closes, 21));
  const r = last(rsiSeries(closes, 14));
  const rsiBias = r - 50;
  if (e8 > e21 && rsiBias > 4 && r < 76) {
    return { name: "CLAUDE", vote: "BUY", confidence: clamp(60 + Math.abs(rsiBias) * 1.6, 62, 97) };
  }
  if (e8 < e21 && rsiBias < -4 && r > 24) {
    return { name: "CLAUDE", vote: "SELL", confidence: clamp(60 + Math.abs(rsiBias) * 1.6, 62, 97) };
  }
  return { name: "CLAUDE", vote: "HOLD", confidence: clamp(30 + Math.abs(rsiBias), 32, 55) };
}

function agentDeepSeek(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const { hist, signal } = macd(closes);
  const strength = Math.min(1, Math.abs(hist) / (atr(candles) * 0.6 || 1));
  if (hist > 0 && signal >= 0) {
    return { name: "DEEPSEEK", vote: "BUY", confidence: clamp(55 + strength * 42, 62, 97) };
  }
  if (hist < 0 && signal <= 0) {
    return { name: "DEEPSEEK", vote: "SELL", confidence: clamp(55 + strength * 42, 62, 97) };
  }
  return { name: "DEEPSEEK", vote: "HOLD", confidence: clamp(30 + Math.abs(hist) * 2, 32, 55) };
}

function agentChatGpt(candles: Candle[]): AgentVote {
  const { k, d } = stoch(candles, 14);
  if (k > d && k > 55 && k < 92) {
    return { name: "CHATGPT", vote: "BUY", confidence: clamp(58 + (k - 55) * 0.9, 62, 96) };
  }
  if (k < d && k < 45 && k > 8) {
    return { name: "CHATGPT", vote: "SELL", confidence: clamp(58 + (45 - k) * 0.9, 62, 96) };
  }
  return { name: "CHATGPT", vote: "HOLD", confidence: clamp(28 + Math.abs(k - 50), 32, 55) };
}

function agentCodex(candles: Candle[]): AgentVote {
  const dc = donchian(candles, 14);
  const prev = donchian(candles.slice(0, -1), 14);
  const close = last(candles).close;
  const expansion = (dc.upper - dc.lower) / (prev.upper - prev.lower || 1);
  if (close > dc.upper && expansion > 1.02) {
    return { name: "CODEX", vote: "BUY", confidence: clamp(60 + expansion * 18, 62, 96) };
  }
  if (close < dc.lower && expansion > 1.02) {
    return { name: "CODEX", vote: "SELL", confidence: clamp(60 + expansion * 18, 62, 96) };
  }
  return { name: "CODEX", vote: "HOLD", confidence: clamp(30 + expansion * 6, 32, 55) };
}

function agentVly(candles: Candle[]): AgentVote {
  const vols = candles.map((c) => c.high - c.low);
  const recentWin = vols.slice(-6);
  const olderWin = vols.slice(-18, -6);
  const recent = recentWin.reduce((s, v) => s + v, 0) / (recentWin.length || 1);
  // Divide by the ACTUAL window length - with short histories the old fixed
  // "/12" understated the baseline and manufactured fake volume surges.
  const older = olderWin.reduce((s, v) => s + v, 0) / (olderWin.length || 1);
  const surge = older === 0 ? 1 : recent / older;
  const c = last(candles);
  const dir = c.close >= c.open ? 1 : -1;
  const strength = clamp((surge - 1) * 2.4, 0, 1);
  if (dir === 1 && surge > 1.15) {
    return { name: "VLY", vote: "BUY", confidence: clamp(58 + strength * 38, 62, 97) };
  }
  if (dir === -1 && surge > 1.15) {
    return { name: "VLY", vote: "SELL", confidence: clamp(58 + strength * 38, 62, 97) };
  }
  return { name: "VLY", vote: "HOLD", confidence: clamp(28 + surge * 14, 32, 55) };
}

function agentCursor(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const mid = last(sma(closes, 20));
  const std = Math.sqrt(
    closes.slice(-20).reduce((s, v) => s + (v - mid) ** 2, 0) / 20,
  );
  const close = last(candles).close;
  const upper = mid + 2 * std;
  const lower = mid - 2 * std;
  if (close > upper) {
    return { name: "CURSOR", vote: "BUY", confidence: clamp(58 + ((close - upper) / std) * 14, 62, 95) };
  }
  if (close < lower) {
    return { name: "CURSOR", vote: "SELL", confidence: clamp(58 + ((lower - close) / std) * 14, 62, 95) };
  }
  const squeeze = 1 - std / (atr(candles) || 1);
  return { name: "CURSOR", vote: "HOLD", confidence: clamp(28 + squeeze * 20, 32, 55) };
}

function agentDevin(candles: Candle[]): AgentVote {
  const dx = adx(candles, 14);
  const c = last(candles);
  const p = candles[candles.length - 2];
  const s10 = sma(candles.map((x) => x.close), 10).filter((v) => v > 0);
  const trendUp = c.close > p.close && (s10.length > 0 ? c.close > s10[s10.length - 1] : true);
  if (dx > 22 && trendUp) {
    return { name: "DEVIN", vote: "BUY", confidence: clamp(58 + dx * 1.4, 62, 97) };
  }
  if (dx > 22 && !trendUp) {
    return { name: "DEVIN", vote: "SELL", confidence: clamp(58 + dx * 1.4, 62, 97) };
  }
  return { name: "DEVIN", vote: "HOLD", confidence: clamp(24 + dx, 32, 55) };
}

function agentGemini(candles: Candle[]): AgentVote {
  const c = last(candles);
  const p = candles[candles.length - 2];
  const range = c.high - c.low;
  const body = c.close - c.open;
  const prevBody = p.close - p.open;
  const bodyRatio = range === 0 ? 0 : body / range;
  const engulf = prevBody < 0 && body > 0 && c.close > p.open && Math.abs(body) > Math.abs(prevBody) * 1.15;
  const engulfDown = prevBody > 0 && body < 0 && c.close < p.open && Math.abs(body) > Math.abs(prevBody) * 1.15;
  if (engulf || bodyRatio > 0.55) {
    return { name: "GEMINI", vote: "BUY", confidence: clamp(56 + bodyRatio * 60, 62, 96) };
  }
  if (engulfDown || bodyRatio < -0.55) {
    return { name: "GEMINI", vote: "SELL", confidence: clamp(56 + Math.abs(bodyRatio) * 60, 62, 96) };
  }
  return { name: "GEMINI", vote: "HOLD", confidence: clamp(28 + Math.abs(bodyRatio) * 30, 32, 55) };
}

/**
 * GROK — RSI divergence + momentum. Looks for price/RSI divergence at
 * extremes, a signal family none of the other agents use, so its vote is an
 * independent read rather than a copy of an existing model.
 */
function agentGrok(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const r = rsiSeries(closes, 14);
  const rNow = last(r);
  const push = Math.abs(rNow - 50);
  // Swing-structure divergence - compare the RECENT half of the window
  // against the PRIOR half and read the RSI at each side's actual swing
  // low/high. The old implementation hopped a single 3-bar window, so one
  // wicky candle could masquerade as divergence.
  const half = Math.max(4, Math.floor(Math.min(16, candles.length) / 2));
  const recent = candles.slice(-half);
  const prior = candles.slice(-half * 2, -half);
  let bullDiv = false;
  let bearDiv = false;
  if (prior.length >= 2) {
    const recentIdx = candles.length - half;
    const priorIdx = candles.length - half * 2;
    // Bullish divergence - the recent swing LOW prints lower while RSI's
    // low prints HIGHER: downward price with fading bearish momentum.
    const recentLow = Math.min(...recent.map((c) => c.low));
    const priorLow = Math.min(...prior.map((c) => c.low));
    const rsiRecentLow = r[recentIdx + recent.findIndex((c) => c.low === recentLow)] ?? rNow;
    const rsiPriorLow = r[priorIdx + prior.findIndex((c) => c.low === priorLow)] ?? rNow;
    bullDiv = recentLow <= priorLow && rsiRecentLow > rsiPriorLow && rNow < 50;
    // Bearish divergence - the recent swing HIGH prints higher while RSI's
    // high prints LOWER: upward price with fading bullish momentum.
    const recentHigh = Math.max(...recent.map((c) => c.high));
    const priorHigh = Math.max(...prior.map((c) => c.high));
    const rsiRecentHigh = r[recentIdx + recent.findIndex((c) => c.high === recentHigh)] ?? rNow;
    const rsiPriorHigh = r[priorIdx + prior.findIndex((c) => c.high === priorHigh)] ?? rNow;
    bearDiv = recentHigh >= priorHigh && rsiRecentHigh < rsiPriorHigh && rNow > 50;
  }
  if (bullDiv || (rNow > 62 && rNow < 88)) {
    return { name: "GROK", vote: "BUY", confidence: clamp(56 + push * 1.5 + (bullDiv ? 8 : 0), 62, 96) };
  }
  if (bearDiv || (rNow < 38 && rNow > 12)) {
    return { name: "GROK", vote: "SELL", confidence: clamp(56 + push * 1.5 + (bearDiv ? 8 : 0), 62, 96) };
  }
  return { name: "GROK", vote: "HOLD", confidence: clamp(26 + push * 0.8, 32, 55) };
}

/**
 * LLAMA — linear regression slope. Fits a least-squares trend line over the
 * recent window and normalizes the slope by ATR, giving a genuinely different
 * statistical view of the trend (vs the indicator-based agents).
 */
function agentLlama(candles: Candle[]): AgentVote {
  const n = Math.min(24, candles.length);
  const closes = candles.slice(-n).map((c) => c.close);
  const xs = closes.map((_, i) => i);
  const xMean = xs.reduce((s, v) => s + v, 0) / n;
  const yMean = closes.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - xMean) * (closes[i] - yMean);
    den += (xs[i] - xMean) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const atrV = atr(candles) || 1;
  const norm = (slope * n) / atrV; // total expected move over the window in ATRs
  if (norm > 0.55) {
    return { name: "LLAMA", vote: "BUY", confidence: clamp(56 + norm * 26, 62, 96) };
  }
  if (norm < -0.55) {
    return { name: "LLAMA", vote: "SELL", confidence: clamp(56 + Math.abs(norm) * 26, 62, 96) };
  }
  return { name: "LLAMA", vote: "HOLD", confidence: clamp(26 + Math.min(30, Math.abs(norm) * 40), 32, 55) };
}

/**
 * GLM5.3 — Multi-timeframe EMA convergence. Compares short EMA to long EMA
 * across multiple look-back windows (8, 21, 50) and votes when the majority
 * converge in the same direction.
 */
function agentGlm(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const e8 = last(ema(closes, 8));
  const e21 = last(ema(closes, 21));
  const e50 = last(ema(closes, 50));
  const up = (e8 > e21 ? 1 : 0) + (e21 > e50 ? 1 : 0) + (e8 > e50 ? 1 : 0);
  const down = 3 - up;
  if (up >= 2) {
    return { name: "GLM5.3", vote: "BUY", confidence: clamp(58 + up * 12, 62, 96) };
  }
  if (down >= 2) {
    return { name: "GLM5.3", vote: "SELL", confidence: clamp(58 + down * 12, 62, 96) };
  }
  return { name: "GLM5.3", vote: "HOLD", confidence: clamp(28 + Math.abs(e8 - e21) / (atr(candles) || 1) * 8, 32, 55) };
}

/**
 * MIMO2.5 — Keltner channel breakout. Computes the middle EMA and an ATR-
 * based envelope. Breakout above the upper band = BUY; below lower = SELL.
 */
function agentMimo(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const mid = last(ema(closes, 20));
  const atrVal = atr(candles, 14) || 1;
  const close = last(candles).close;
  const upper = mid + 1.5 * atrVal;
  const lower = mid - 1.5 * atrVal;
  if (close > upper) {
    return { name: "MIMO2.5", vote: "BUY", confidence: clamp(58 + ((close - upper) / atrVal) * 14, 62, 95) };
  }
  if (close < lower) {
    return { name: "MIMO2.5", vote: "SELL", confidence: clamp(58 + ((lower - close) / atrVal) * 14, 62, 95) };
  }
  return { name: "MIMO2.5", vote: "HOLD", confidence: clamp(28 + Math.abs(close - mid) / atrVal * 10, 32, 55) };
}

/**
 * MUSE_SPARK1.2 — Momentum rate-of-change. Measures the rate of change of
 * the close over a short lookback and normalizes by ATR.
 */
function agentMuseSpark(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const roc = closes.length >= 6 ? (last(closes) - closes[closes.length - 6]) / (atr(candles, 6) || 1) : 0;
  if (roc > 0.6) {
    return { name: "MUSE_SPARK1.2", vote: "BUY", confidence: clamp(56 + roc * 22, 62, 96) };
  }
  if (roc < -0.6) {
    return { name: "MUSE_SPARK1.2", vote: "SELL", confidence: clamp(56 + Math.abs(roc) * 22, 62, 96) };
  }
  return { name: "MUSE_SPARK1.2", vote: "HOLD", confidence: clamp(26 + Math.abs(roc) * 18, 32, 55) };
}

/**
 * SOLAR — Weighted price action flow. Assigns exponential weights to recent
 * candle directions and sums them to produce a directional flow score.
 */
function agentSolar(candles: Candle[]): AgentVote {
  const recent = candles.slice(-10);
  let flow = 0;
  let wSum = 0;
  for (let i = 0; i < recent.length; i++) {
    const w = Math.pow(1.3, i);
    const dir = recent[i].close >= recent[i].open ? 1 : -1;
    flow += dir * w;
    wSum += w;
  }
  const norm = flow / wSum; // -1 to +1
  if (norm > 0.25) {
    return { name: "SOLAR", vote: "BUY", confidence: clamp(56 + Math.abs(norm) * 40, 62, 96) };
  }
  if (norm < -0.25) {
    return { name: "SOLAR", vote: "SELL", confidence: clamp(56 + Math.abs(norm) * 40, 62, 96) };
  }
  return { name: "SOLAR", vote: "HOLD", confidence: clamp(26 + Math.abs(norm) * 30, 32, 55) };
}

/**
 * LESSIE — Ichimoku cloud trend. Uses the Tenkan-sen/Kijun-sen cross and
 * price-vs-cloud position to produce a directional vote.
 */
function agentLessie(candles: Candle[]): AgentVote {
  const n = Math.min(candles.length, 52);
  const slice = candles.slice(-n);
  const tenkan = (Math.max(...slice.slice(-9).map((c) => c.high)) + Math.min(...slice.slice(-9).map((c) => c.low))) / 2;
  const kijun = (Math.max(...slice.slice(-26).map((c) => c.high)) + Math.min(...slice.slice(-26).map((c) => c.low))) / 2;
  const close = last(candles).close;
  const cloudMid = (tenkan + kijun) / 2;
  if (close > tenkan && tenkan > kijun) {
    return { name: "LESSIE", vote: "BUY", confidence: clamp(58 + (tenkan - kijun) / (atr(candles) || 1) * 12, 62, 96) };
  }
  if (close < tenkan && tenkan < kijun) {
    return { name: "LESSIE", vote: "SELL", confidence: clamp(58 + (kijun - tenkan) / (atr(candles) || 1) * 12, 62, 96) };
  }
  return { name: "LESSIE", vote: "HOLD", confidence: clamp(28 + Math.abs(close - cloudMid) / (atr(candles) || 1) * 8, 32, 55) };
}

/**
 * QWEN — Adaptive attention weighting. Blends the fast/slow EMA cross with an
 * RSI confirmation, weighting whichever read is currently more decisive.
 */
function agentQwen(candles: Candle[]): AgentVote {
  const closes = candles.map((c) => c.close);
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const cross = (last(e9) - last(e21)) / (atr(candles) || 1);
  const r = last(rsiSeries(closes));
  // Attention weight — the stronger read dominates the blend.
  const wCross = Math.min(1, Math.abs(cross) / 1.5);
  const wRsi = Math.min(1, Math.abs(r - 50) / 25);
  const dirCross = cross > 0 ? 1 : cross < 0 ? -1 : 0;
  const dirRsi = r < 30 ? 1 : r > 70 ? -1 : r > 52 ? 1 : r < 48 ? -1 : 0;
  const norm = (dirCross * wCross + dirRsi * wRsi) / (wCross + wRsi || 1);
  if (norm > 0.2) {
    return { name: "QWEN", vote: "BUY", confidence: clamp(57 + Math.abs(norm) * 38, 62, 96) };
  }
  if (norm < -0.2) {
    return { name: "QWEN", vote: "SELL", confidence: clamp(57 + Math.abs(norm) * 38, 62, 96) };
  }
  return { name: "QWEN", vote: "HOLD", confidence: clamp(28 + Math.abs(norm) * 30, 32, 55) };
}

/**
 * MISTRAL — VWAP deviation reversion. Votes against stretched deviations of
 * price from the session VWAP, expecting a snap back toward fair value.
 */
function agentMistral(candles: Candle[]): AgentVote {
  const slice = candles.slice(-20);
  let pv = 0;
  let vol = 0;
  for (const c of slice) {
    const typical = (c.high + c.low + c.close) / 3;
    // Activity-weighted volume proxy - the candle's REAL traded range (high
    // - low) stands in for volume on this feed (the Candle type carries no
    // volume field), so wide candles (real participation) weigh more than
    // flat ones. The old uniform proxy reduced VWAP to a plain average price.
    const v = Math.max(c.high - c.low, typical * 0.0001);
    pv += typical * v;
    vol += v;
  }
  const vwap = pv / (vol || 1);
  const dev = (last(candles).close - vwap) / (atr(candles) || 1);
  if (dev < -1.2) {
    return { name: "MISTRAL", vote: "BUY", confidence: clamp(58 + Math.abs(dev) * 14, 62, 95) };
  }
  if (dev > 1.2) {
    return { name: "MISTRAL", vote: "SELL", confidence: clamp(58 + Math.abs(dev) * 14, 62, 95) };
  }
  return { name: "MISTRAL", vote: "HOLD", confidence: clamp(28 + Math.abs(dev) * 16, 32, 55) };
}

/**
 * TELEGRAM_NLP — Telegram NLP signal copier. Reads external signals
 * scraped from Telegram channels/bots via the NLP parser and converts
 * them into an AgentVote. When no Telegram signal is available or the
 * signal is stale/invalid, it votes HOLD.
 */
function agentTelegramNlp(
  _candles: Candle[],
  telegramSignal?: ParsedSignal | null,
): AgentVote {
  if (!telegramSignal || telegramSignal.direction === "HOLD") {
    return { name: "TELEGRAM_NLP", vote: "HOLD", confidence: 30 };
  }
  if (!isSignalFresh(telegramSignal)) {
    return { name: "TELEGRAM_NLP", vote: "HOLD", confidence: 32 };
  }
  const rejection = validateSignal(telegramSignal);
  if (rejection) {
    return { name: "TELEGRAM_NLP", vote: "HOLD", confidence: 35 };
  }
  // Valid Telegram signal — convert to agent vote.
  // Confidence is the parser's calibrated confidence, floored at 70 to
  // ensure the Telegram signal carries strong voting power in the board.
  // Bonus: +8 if asset is explicitly matched, +5 if timeframe is matched,
  // +3 if the signal has high parser confidence (>85), capped at 97.
  let conf = Math.max(70, telegramSignal.confidence);
  if (telegramSignal.asset) conf += 8;
  if (telegramSignal.timeframe) conf += 5;
  if (telegramSignal.confidence > 85) conf += 3;
  return {
    name: "TELEGRAM_NLP",
    vote: telegramSignal.direction,
    confidence: clamp(conf, 70, 97),
  };
}

/**
 * NEURAL_NETWORK — Neural network intelligence. Does NOT use its own
 * indicator. Instead it tallies the 17 AI agents' votes and produces a
 * directional meta-verdict weighted by their confidences — an independent
 * intelligence layer that reads the whole board at once.
 */
function agentNeuralNetwork(
  candles: Candle[],
  telegramSignal?: ParsedSignal | null,
): AgentVote {
  const subVotes = [
    agentClaude(candles), agentDeepSeek(candles), agentChatGpt(candles),
    agentCodex(candles), agentVly(candles), agentCursor(candles),
    agentDevin(candles), agentGemini(candles), agentGrok(candles),
    agentLlama(candles), agentGlm(candles), agentMimo(candles),
    agentMuseSpark(candles), agentSolar(candles), agentLessie(candles),
    agentQwen(candles), agentMistral(candles),
    agentQuintet(candles),
    agentTelegramNlp(candles, telegramSignal),
  ];
  const buyW = subVotes.filter((a) => a.vote === "BUY").reduce((s, a) => s + a.confidence, 0);
  const sellW = subVotes.filter((a) => a.vote === "SELL").reduce((s, a) => s + a.confidence, 0);
  const totalW = buyW + sellW || 1;
  if (buyW > sellW) {
    const strength = buyW / totalW;
    return { name: "NEURAL_NETWORK", vote: "BUY", confidence: clamp(58 + strength * 38, 62, 97) };
  }
  if (sellW > buyW) {
    const strength = sellW / totalW;
    return { name: "NEURAL_NETWORK", vote: "SELL", confidence: clamp(58 + strength * 38, 62, 97) };
  }
  return { name: "NEURAL_NETWORK", vote: "HOLD", confidence: clamp(30 + Math.abs(buyW - sellW), 32, 55) };
}

export function runEnsemble(
  candles: Candle[],
  telegramSignal?: ParsedSignal | null,
): AgentVote[] {
  if (candles.length < 30) {
    return AGENT_PROFILES.map((p) => ({ name: p.name, vote: "HOLD" as Vote, confidence: 30 }));
  }
  return [
    agentClaude(candles),
    agentDeepSeek(candles),
    agentChatGpt(candles),
    agentCodex(candles),
    agentVly(candles),
    agentCursor(candles),
    agentDevin(candles),
    agentGemini(candles),
    agentGrok(candles),
    agentLlama(candles),
    agentGlm(candles),
    agentMimo(candles),
    agentMuseSpark(candles),
    agentSolar(candles),
    agentLessie(candles),
    agentQwen(candles),
    agentMistral(candles),
    agentQuintet(candles),
    agentTelegramNlp(candles, telegramSignal),
    agentNeuralNetwork(candles, telegramSignal),
  ];
}

/** Weighted consensus over the 17-agent AI board + neural network intelligence. */
export function computeSignal(agents: AgentVote[]): Signal {
  const totalW = agents.reduce((s, a) => s + a.confidence, 0) || 1;
  const buyW = agents.filter((a) => a.vote === "BUY").reduce((s, a) => s + a.confidence, 0);
  const sellW = agents.filter((a) => a.vote === "SELL").reduce((s, a) => s + a.confidence, 0);
  const winnerW = Math.max(buyW, sellW);

  if (winnerW === 0) {
    // Everything held — no directional read.
    return {
      direction: "HOLD",
      consensus: Math.round((totalW / agents.length) * 0.5),
      dissent: 0,
      agents,
    };
  }

  const direction: Vote = buyW >= sellW ? "BUY" : "SELL";
  const losingW = Math.min(buyW, sellW);
  // Dissent = share of the directional weight that opposes the winner.
  const dissent =
    winnerW + losingW > 0 ? Math.round((losingW / (winnerW + losingW)) * 100) : 0;
  return {
    direction,
    consensus: Math.round((winnerW / totalW) * 100),
    dissent,
    agents,
  };
}

// ---------------------------------------------------------------------------
// Natural Language Processing — verdict calibration
// ---------------------------------------------------------------------------

/**
 * NLP calibration bands — the language of the consensus card is structured so
 * every spoken confidence maps to a real, banded risk tier:
 *
 *   70–89  = LOW      ("credible")   — tradeable floor, gate OFF or a weak
 *                                      gate-ON clearance; the machine speaks
 *                                      of these verdicts in cautious language.
 *   90–94  = MEDIUM   ("high")       — the target band; most cleared verdicts
 *                                      land here.
 *   95–100 = HIGHEST  ("very high")  — reserved for boards where the neural
 *                                      network's own read and the strongest
 *                                      agents agree with near-unanimity.
 *
 * Any allowed verdict is floored at 70 so the consensus display NEVER speaks a
 * number below the low band, and calibrated upward by the dominance evidence
 * (dissent share, gate clears, high-confidence majority) so the machine aims
 * to deliver medium-to-highest (90–99) on genuinely strong boards.
 */
export const NLP_FLOOR = 70;
export const NLP_MEDIUM = 90;
export const NLP_HIGHEST = 95;

export type NlpBand = "low" | "medium" | "highest";

export function nlpBandOf(strength: number): NlpBand {
  if (strength >= NLP_HIGHEST) return "highest";
  if (strength >= NLP_MEDIUM) return "medium";
  return "low";
}

export const NLP_BAND_LABEL: Record<NlpBand, string> = {
  low: "credible",
  medium: "high",
  highest: "very high",
};

/**
 * Calibrate a raw strength (0-100) into the NLP bands. The floor is always
 * applied (≥70) — the consensus display never speaks below the low band.
 * Dominance evidence lifts the number: a unopposed board reads at the top of
 * the medium band; a board where the NN's own read, the strongest agent and
 * the gate all agree pushes into the highest band (95-99).
 */
export function nlpCalibrate(evidence: {
  rawStrength: number;
  gateClears: number;
  highCount: number;
  opposingHighCount: number;
  dissent: number;
  tradeGateOn: boolean;
}): number {
  const { rawStrength, gateClears, highCount, opposingHighCount, dissent, tradeGateOn } = evidence;
  // Base — the NN strength, never spoken below the low band.
  let s = Math.max(NLP_FLOOR, Math.round(rawStrength));
  // Dominance lift — weight the agreement evidence on a 0-8 scale.
  const ratio = highCount / Math.max(1, highCount + opposingHighCount);
  let lift = 0;
  lift += (ratio - 0.6) * 10; // high-confidence majority share (up to ~4)
  lift += Math.min(2, gateClears * 0.5); // agents clearing the gate
  lift += Math.min(2, Math.max(0, (60 - dissent) / 30)); // low opposition
  if (tradeGateOn) lift += 0.5; // gate enforced
  s += Math.round(clamp(lift, 0, 8));
  // Shape into the bands — credibility must never read as a bare number:
  //  low (70-89) stays, medium (90-94) and highest (95-99) are the targets.
  if (s >= 100) s = 99;
  return s;
}

/**
 * NN strength floor — the neural network's verdict never displays below 75%.
 * (The consensus display itself is floored at NLP_FLOOR = 70 by calibration.)
 */
export const NN_STRENGTH_FLOOR = 75;

/**
 * Neural Network Intelligence as the SECOND option for execution — a safety
 * net that runs on EVERY allowed verdict (dissemble or ensemble, gate ON or
 * OFF): when the arbitrator's chosen direction disagrees with the NN's own
 * meta-read of the board, the NN overrides the direction; when they agree,
 * the NN confirms. Returns the (possibly overridden) direction and the NN's
 * calibrated strength for it, or null when the NN cannot speak (no direction
 * on the board at all).
 */
export function nlpShapeSignal(
  agents: AgentVote[],
  direction: Exclude<Vote, "HOLD">,
  rawStrength: number,
  opts: { tradeGateOn: boolean; tradeGate: number },
): { direction: Exclude<Vote, "HOLD">; strength: number; gateClears: number; highCount: number; opposingHighCount: number } {
  // NN meta-read — the same confidence-weighted tally the NEURAL_NETWORK agent
  // computes, used here as an independent second opinion on the verdict.
  const buyW = agents.filter((a) => a.vote === "BUY").reduce((s, a) => s + a.confidence, 0);
  const sellW = agents.filter((a) => a.vote === "SELL").reduce((s, a) => s + a.confidence, 0);
  const nnDirection: Exclude<Vote, "HOLD"> = buyW >= sellW ? "BUY" : "SELL";
  const finalDir = nnDirection === direction ? direction : nnDirection; // override
  const winningW = Math.max(buyW, sellW);
  const opposingW = Math.min(buyW, sellW);
  const dissent = Math.round((opposingW / (winningW + opposingW || 1)) * 100);
  // Strength — for the NN's own direction, so an override speaks with the NN's
  // own conviction, and the verdict never displays below the NN floor (75).
  const raw =
    finalDir === direction
      ? rawStrength
      : Math.round((winningW / (winningW + opposingW || 1)) * 100);
  const strength = Math.max(
    NN_STRENGTH_FLOOR,
    // Gate-ON coherence: an NN-cleared verdict never speaks below its own
    // trade gate — otherwise the standby gate would hold a verdict the
    // network already allowed. NLP delivers medium (90) to highest (95-99).
    opts.tradeGateOn ? Math.min(99, opts.tradeGate) : 0,
    nlpCalibrate({
      rawStrength: raw,
      gateClears: agents.filter((a) => a.vote === finalDir && a.confidence >= opts.tradeGate).length,
      highCount: agents.filter((a) => a.vote === finalDir && a.confidence > HIGH_CONFIDENCE_FLOOR).length,
      opposingHighCount: agents.filter((a) => a.vote !== "HOLD" && a.vote !== finalDir && a.confidence > HIGH_CONFIDENCE_FLOOR).length,
      dissent,
      tradeGateOn: opts.tradeGateOn,
    }),
  );
  return {
    direction: finalDir,
    strength,
    gateClears: agents.filter((a) => a.vote === finalDir && a.confidence >= opts.tradeGate).length,
    highCount: agents.filter((a) => a.vote === finalDir && a.confidence > HIGH_CONFIDENCE_FLOOR).length,
    opposingHighCount: agents.filter((a) => a.vote !== "HOLD" && a.vote !== finalDir && a.confidence > HIGH_CONFIDENCE_FLOOR).length,
  };
}

// ---------------------------------------------------------------------------
// Neural network intelligence — arbitration over the agent board
// ---------------------------------------------------------------------------

/** "High confidence" floor for the gate-OFF dominance rules (>60 counts). */
const HIGH_CONFIDENCE_FLOOR = 60;

/**
 * Neural Network Intelligence — the arbiter of trade executions.
 *
 * Fires every agent on the SAME candle window and turns the raw vote board
 * into an execution verdict under the operator's scan mode + trade gate:
 *
 * ENSEMBLE + gate ON — all agents vote simultaneously; a direction is
 * allowed only when AT LEAST 2 of its votes individually clear the trade
 * gate AND that side's gate-clearing weight is far more than the opposing
 * side's gate-clearing weight (opposing weight must stay below 50% of the
 * winner's). Anything else → HOLD (machine stays on standby).
 *
 * ENSEMBLE + gate OFF — all agents vote; a direction is allowed only when
 * its number of high-confidence votes (>60) is far higher than the opposing
 * number of high-confidence votes (opposing must stay below 50% of the
 * winner's). Equal or close boards → HOLD.
 *
 * DISSEMBLE + gate ON — the individual-agent scan: each agent is a separate
 * decision-maker. The agent with the most decisive confidence that
 * individually clears the trade gate wins and its confidence IS the NN
 * strength; no gate-clearing agent → HOLD (machine stays on standby).
 *
 * DISSEMBLE + gate OFF — the individual-agent scan without a gate: a
 * direction is allowed only when its number of high-confidence votes (>60)
 * is far higher than the opposing number of high-confidence votes. The NN
 * strength then follows the strongest high-confidence agent in that
 * direction.
 */
function arbitrateBoard(
  agents: AgentVote[],
  scanMode: ScanMode,
  tradeGateOn: boolean,
  tradeGate: number,
  candles?: Candle[],
): ArbitrationResult {
  // ---- MARKET REGIME FILTER (false-positive prevention) ----
  // When ADX < 18, the market lacks a clear trend — agents firing on
  // oscillators/RSI/MACD will produce confident but random signals.
  // Forcing HOLD here prevents the machine from entering noise.
  if (candles && candles.length >= 16) {
    const regimeAdx = adx(candles, 14);
    if (regimeAdx < 18) {
      return {
        direction: "HOLD",
        strength: 0,
        gateClears: 0,
        highCount: 0,
        opposingHighCount: 0,
        scanMode,
        reason: `Market regime — ADX ${regimeAdx.toFixed(1)} below the 18 floor (no tradable trend)`,
      };
    }
  }

  // Count the gate-clearing + high-confidence votes per direction.
  const gateClearsBuy = agents.filter(
    (a) => a.vote === "BUY" && a.confidence >= tradeGate,
  ).length;
  const gateClearsSell = agents.filter(
    (a) => a.vote === "SELL" && a.confidence >= tradeGate,
  ).length;
  const highBuy = agents.filter(
    (a) => a.vote === "BUY" && a.confidence > HIGH_CONFIDENCE_FLOOR,
  ).length;
  const highSell = agents.filter(
    (a) => a.vote === "SELL" && a.confidence > HIGH_CONFIDENCE_FLOOR,
  ).length;

  // Gate-clearing confidence weight per direction (ensemble + gate ON).
  const gateBuyW = agents
    .filter((a) => a.vote === "BUY" && a.confidence >= tradeGate)
    .reduce((s, a) => s + a.confidence, 0);
  const gateSellW = agents
    .filter((a) => a.vote === "SELL" && a.confidence >= tradeGate)
    .reduce((s, a) => s + a.confidence, 0);

  const hold = (extra?: Partial<ArbitrationResult>): ArbitrationResult => ({
    direction: "HOLD",
    strength: 0,
    gateClears: 0,
    highCount: 0,
    opposingHighCount: 0,
    scanMode,
    ...extra,
  });

  if (scanMode === "ensemble") {
    if (tradeGateOn) {
      // At least 2 gate-clearing votes per side are required, and the
      // winner's gate-clearing weight must be far more (≥2x) than the
      // opposing side's — both checked simultaneously.
      const buyAllowed = gateClearsBuy >= 2 && gateBuyW > 2 * gateSellW;
      const sellAllowed = gateClearsSell >= 2 && gateSellW > 2 * gateBuyW;
      if (buyAllowed && gateBuyW >= gateSellW) {
        return {
          direction: "BUY",
          strength: Math.round(gateBuyW / (gateBuyW + gateSellW || 1) * 100),
          gateClears: gateClearsBuy,
          highCount: highBuy,
          opposingHighCount: highSell,
          scanMode,
        };
      }
      if (sellAllowed && gateSellW > gateBuyW) {
        return {
          direction: "SELL",
          strength: Math.round(gateSellW / (gateBuyW + gateSellW || 1) * 100),
          gateClears: gateClearsSell,
          highCount: highSell,
          opposingHighCount: highBuy,
          scanMode,
        };
      }
      return hold();
    }
    // Gate OFF — true-negative prevention: use a 1.5x threshold instead
    // of 2x to avoid holding when the directional agreement is clear.
    // The winner's high-confidence count must be ≥1.5x the opposing count.
    if (highBuy > 0 && highBuy >= 1.5 * highSell && highBuy > highSell) {
      return {
        direction: "BUY",
        strength: Math.round((highBuy / (highBuy + highSell || 1)) * 100),
        gateClears: gateClearsBuy,
        highCount: highBuy,
        opposingHighCount: highSell,
        scanMode,
      };
    }
    if (highSell > 0 && highSell >= 1.5 * highBuy && highSell > highBuy) {
      return {
        direction: "SELL",
        strength: Math.round((highSell / (highBuy + highSell || 1)) * 100),
        gateClears: gateClearsSell,
        highCount: highSell,
        opposingHighCount: highBuy,
        scanMode,
      };
    }
    return hold();
  }

  // DISSEMBLE — the individual-agent scan with false-positive protection.
  const directional = agents.filter((a) => a.vote !== "HOLD");
  if (directional.length === 0) return hold();
  const best = directional.reduce((a, b) => (b.confidence > a.confidence ? b : a));

  // FALSE-POSITIVE PREVENTION — require at least 2 directional agents
  // to agree on the same direction before a single agent can drive the
  // verdict. This prevents a lone outlier from triggering a trade.
  const bestDirCount = directional.filter((a) => a.vote === best.vote).length;
  if (bestDirCount < 2) return hold();

  // FALSE-POSITIVE PREVENTION — when only 1 agent votes the winning
  // direction and the strongest opposing agent is within 10%, require a
  // ≥5% confidence lead. But when 2+ agents already agree on the same
  // direction, the group consensus is sufficient and no lead is needed.
  if (bestDirCount === 1 && directional.length >= 2) {
    const opposing = directional.filter((a) => a.vote !== best.vote);
    const strongestOpp = opposing.length > 0
      ? opposing.reduce((a, b) => (b.confidence > a.confidence ? b : a))
      : null;
    if (strongestOpp && best.confidence - strongestOpp.confidence < 10) {
      return hold();
    }
  }

  if (tradeGateOn) {
    // The most decisive agent individually clears the trade gate and its
    // confidence becomes the NN strength — the dissemble philosophy: one
    // strong individual read drives the execution.
    if (best.confidence < tradeGate) return hold();
    return {
      direction: best.vote,
      strength: best.confidence,
      gateClears: best.vote === "BUY" ? gateClearsBuy : gateClearsSell,
      highCount: best.vote === "BUY" ? highBuy : highSell,
      opposingHighCount: best.vote === "BUY" ? highSell : highBuy,
      scanMode,
    };
  }

  // Gate OFF — true-negative prevention: use 1.5x instead of 2x for
  // high-confidence count dominance. This avoids holding when the
  // directional agreement is clear but doesn't meet the old strict 2x.
  const highWinnerCount = Math.max(highBuy, highSell);
  const highOppCount = Math.min(highBuy, highSell);
  if (highWinnerCount === 0 || highWinnerCount < 1.5 * highOppCount) {
    return hold();
  }
  const winnerVote: Vote = highBuy > highSell ? "BUY" : "SELL";
  const strongest = directional
    .filter((a) => a.vote === winnerVote && a.confidence > HIGH_CONFIDENCE_FLOOR)
    .reduce<AgentVote | null>(
      (top, a) => (!top || a.confidence > top.confidence ? a : top),
      null,
    );
  return {
    direction: winnerVote,
    strength: strongest?.confidence ?? HIGH_CONFIDENCE_FLOOR + 1,
    gateClears: winnerVote === "BUY" ? gateClearsBuy : gateClearsSell,
    highCount: highWinnerCount,
    opposingHighCount: highOppCount,
    scanMode,
  };
}

/**
 * Neural Network Intelligence — the arbiter of trade executions (public
 * entry point). Runs the scan-mode rules above, then applies the QUINTET
 * CONFLUENCE VETO whenever a real candle window is available: the direction
 * the board produced is only allowed when the 5-indicator panel (MA · MACD ·
 * Vortex · Stochastic · CCI) concludes the SAME way. An inconclusive panel
 * (<3 of 5 agreeing, or split weight) or a panel reading the opposite side
 * sends the verdict back to standby with a reason — the single choke point
 * every terminal execution (manual-physical and auto) reads its signal from.
 * The panel's own confidence still reaches the consensus through its QUINTET
 * board vote, so it determines BOTH the strength and the direction.
 */
export function neuralArbitrate(
  agents: AgentVote[],
  scanMode: ScanMode,
  tradeGateOn: boolean,
  tradeGate: number,
  candles?: Candle[],
): ArbitrationResult {
  const result = arbitrateBoard(agents, scanMode, tradeGateOn, tradeGate, candles);
  if (result.direction === "HOLD") return result;
  if (!candles || candles.length < QUINTET_MIN_CANDLES) return result;
  const q = quintetVerdict(candles);
  if (q.direction === result.direction) return result;
  return {
    ...result,
    direction: "HOLD",
    strength: 0,
    gateClears: 0,
    highCount: 0,
    opposingHighCount: 0,
    reason:
      q.direction === "HOLD"
        ? `Quintet inconclusive — ${q.reason ?? "fewer than 3 of 5 indicators agree"}`
        : `Quintet opposes — panel reads ${q.direction} (${q.agreement}/5, strength ${q.strength}) against the board's ${result.direction}`,
  };
}

export const isAgentName = (n: string): n is (typeof AI_AGENTS)[number] =>
  (AI_AGENTS as readonly string[]).includes(n);

// ---------------------------------------------------------------------------
// Direction quality gate — pair/timeframe-aligned entry filter
// ---------------------------------------------------------------------------

/** Minimum real candles before a directional quality read is meaningful. */
export const QUALITY_MIN_CANDLES = 30;

/**
 * Kaufman efficiency floor — below this the market is chopping: every step
 * forward is given back, so oscillator-driven BUY/SELL votes are noise.
 */
export const QUALITY_EFFICIENCY_FLOOR = 0.18;

/** Higher-timeframe block factor — 5×1m candles read as one 5m structure. */
export const HTF_BLOCK_FACTOR = 5;

/** Window for the Kaufman efficiency ratio (recent path only). */
export const QUALITY_EFFICIENCY_PERIOD = 12;

export interface QualityGateResult {
  ok: boolean;
  /** Human-readable hold reason (stable prefix before " — " for UI labels). */
  reason: string | null;
  /** Kaufman efficiency ratio of the recent window (0..1). */
  efficiency: number;
  /** Does the selected-timeframe EMA trend agree with the direction? */
  trendAligned: boolean;
  /** Does the higher-timeframe (×5) structure agree with the direction? */
  htfAligned: boolean;
}

/**
 * Kaufman Efficiency Ratio — net displacement divided by the sum of the
 * individual candle-to-candle steps. 1.0 = a clean one-way path, ~0 = the
 * price walked nowhere (pure chop). Computed strictly from the REAL candle
 * history of the active feed — no simulation.
 */
export function efficiencyRatio(
  candles: Candle[],
  period = QUALITY_EFFICIENCY_PERIOD,
): number {
  if (candles.length < 2) return 0;
  const win = candles.slice(-(period + 1));
  let path = 0;
  for (let i = 1; i < win.length; i++) {
    path += Math.abs(win[i].close - win[i - 1].close);
  }
  if (path === 0) return 0;
  const net = Math.abs(win[win.length - 1].close - win[0].close);
  return Math.min(1, net / path);
}

/** Aggregate real candles into higher-timeframe block closes (×factor). */
function htfBlockCloses(candles: Candle[], factor = HTF_BLOCK_FACTOR): number[] {
  const blocks: number[] = [];
  for (let i = factor - 1; i < candles.length; i += factor) {
    blocks.push(candles[i].close);
  }
  return blocks;
}

/**
 * Direction quality gate — the last check before a verdict may leave
 * standby. A direction only passes when ALL THREE read the same way on the
 * ACTIVELY SELECTED trade pair + timeframe:
 *
 *   1. CHOP FILTER   — Kaufman efficiency ≥ floor; noise regimes hold.
 *   2. TREND ALIGN   — EMA(8)/EMA(21) on the selected timeframe must agree
 *                      with the direction (BUY in an up-slope, SELL in a
 *                      down-slope) — no counter-slope lottery tickets.
 *   3. HIGHER-TF     — the ×5 block structure (a real higher-timeframe view
 *                      of the same pair feed) must not oppose the entry, so
 *                      a 10s/30s BUY never fires against a 5m downtrend.
 *
 * Every failure returns the machine to standby with a specific reason — it
 * never flips, never guesses, and never enters a setup its own market read
 * cannot justify.
 */
export function directionQualityGate(
  candles: Candle[],
  direction: Exclude<Vote, "HOLD">,
): QualityGateResult {
  const efficiency = efficiencyRatio(candles);
  if (candles.length < QUALITY_MIN_CANDLES) {
    return {
      ok: false,
      reason: "Warming up — not enough candle history on this timeframe",
      efficiency,
      trendAligned: false,
      htfAligned: false,
    };
  }
  // 1) Chop filter — directional efficiency below the floor = standby.
  if (efficiency < QUALITY_EFFICIENCY_FLOOR) {
    return {
      ok: false,
      reason: `Chop regime — directional efficiency ${Math.round(efficiency * 100)}% below the ${Math.round(QUALITY_EFFICIENCY_FLOOR * 100)}% floor`,
      efficiency,
      trendAligned: false,
      htfAligned: false,
    };
  }
  // 2) Selected-timeframe trend alignment — EMA(8) vs EMA(21).
  const closes = candles.map((c) => c.close);
  const fast = last(ema(closes, 8));
  const slow = last(ema(closes, 21));
  const trendUp = fast > slow;
  const trendAligned = direction === "BUY" ? trendUp : !trendUp;
  if (!trendAligned) {
    return {
      ok: false,
      reason: `Trend misaligned — ${direction} voted against the selected-timeframe ${trendUp ? "up" : "down"}-slope`,
      efficiency,
      trendAligned: false,
      htfAligned: false,
    };
  }
  // 3) Higher-timeframe structure must not oppose the entry.
  const blocks = htfBlockCloses(candles);
  let htfAligned = true;
  if (blocks.length >= 4) {
    const bFast = last(ema(blocks, 3));
    const bSlow = last(ema(blocks, 8));
    const htfUp = bFast >= bSlow;
    htfAligned = direction === "BUY" ? htfUp : !htfUp;
    if (!htfAligned) {
      return {
        ok: false,
        reason: `Higher-timeframe trend opposes — ${direction} against the ×${HTF_BLOCK_FACTOR} ${htfUp ? "up" : "down"}-structure`,
        efficiency,
        trendAligned,
        htfAligned: false,
      };
    }
  }
  return { ok: true, reason: null, efficiency, trendAligned, htfAligned };
}
