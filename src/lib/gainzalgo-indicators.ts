// GainzAlgo buy/sell indicator presets — computed on the real GainzAlgo
// candles loaded in the terminal chart.
//
// Each preset uses the strategy parameters GainzAlgo publishes for its chart
// plugins (Standard, Pro, V2 Essential, V2 Proficient, V2 Alpha):
//   · Engulfing candle whose body covers more than `csi` of the candle's
//     true range (stability filter).
//   · RSI(14) below `rsiThreshold` for a BUY, above `100 - rsiThreshold` for
//     a SELL.
//   · A close above/below the close `candleDeltaLength` bars earlier (move in
//     the opposite direction of the signal).
//   · Optional no-repeat rule (skip a signal in the same direction as the
//     last one) and optional ATR(14) take-profit / stop-loss levels.
//
// RSI and ATR use Wilder's RMA smoothing (seeded with the first simple
// average), matching the GainzAlgo chart engine.

import type { GainzBar } from "./gainzalgo";

export type GainzRrr = "1:1" | "2:3" | "1:2" | "1:4";

export interface GainzTpSlConfig {
  multiplier: number;
  rrr: GainzRrr;
  precision: number;
}

export interface GainzStrategy {
  id: string;
  name: string;
  /** Minimum body / true-range ratio for a signal candle. */
  csi: number;
  /** BUY needs RSI below this; SELL needs RSI above 100 - this. */
  rsiThreshold: number;
  /** Bars used for the opposite-direction close comparison. */
  candleDeltaLength: number;
  /** Skip a signal in the same direction as the previous signal. */
  noRepeat: boolean;
  tpSl: GainzTpSlConfig | null;
}

const TP_SL_DEFAULT: GainzTpSlConfig = {
  multiplier: 1,
  rrr: "1:2",
  precision: 2,
};

export const GAINZ_STRATEGIES: readonly GainzStrategy[] = [
  {
    id: "gainzalgo-standard",
    name: "GainzAlgo Standard",
    csi: 0.5,
    rsiThreshold: 50,
    candleDeltaLength: 5,
    noRepeat: false,
    tpSl: null,
  },
  {
    id: "gainzalgo-pro",
    name: "GainzAlgo Pro",
    csi: 0.5,
    rsiThreshold: 50,
    candleDeltaLength: 5,
    noRepeat: true,
    tpSl: null,
  },
  {
    id: "gainzalgo-v2-essential",
    name: "GainzAlgo V2 Essential",
    csi: 0.5,
    rsiThreshold: 70,
    candleDeltaLength: 4,
    noRepeat: true,
    tpSl: TP_SL_DEFAULT,
  },
  {
    id: "gainzalgo-v2-proficient",
    name: "GainzAlgo V2 Proficient",
    csi: 0.7,
    rsiThreshold: 60,
    candleDeltaLength: 4,
    noRepeat: true,
    tpSl: TP_SL_DEFAULT,
  },
  {
    id: "gainzalgo-v2-alpha",
    name: "GainzAlgo V2 Alpha",
    csi: 0.7,
    rsiThreshold: 80,
    candleDeltaLength: 10,
    noRepeat: true,
    tpSl: TP_SL_DEFAULT,
  },
];

export const DEFAULT_GAINZ_STRATEGY_ID = "gainzalgo-v2-alpha";

export function getGainzStrategy(id: string): GainzStrategy | null {
  return GAINZ_STRATEGIES.find((s) => s.id === id) ?? null;
}

export function describeGainzStrategy(s: GainzStrategy): string {
  const parts = [
    `Engulfing candle with stability above ${s.csi.toFixed(2)}`,
    `RSI(14) below ${s.rsiThreshold} for a buy, above ${100 - s.rsiThreshold} for a sell`,
    `${s.candleDeltaLength}-bar close move in the opposite direction`,
  ];
  if (s.noRepeat) parts.push("no repeated same-direction signals");
  if (s.tpSl) parts.push(`TP/SL ${s.tpSl.rrr} × ATR(14)`);
  return `${parts.join(" · ")}.`;
}

// ──────────────────────────────────────────────────────────────────────────
// Wilder RMA / RSI / ATR
// ──────────────────────────────────────────────────────────────────────────

function rma(values: (number | null)[], length: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const alpha = 1 / length;
  let seedTotal = 0;
  let seedCount = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (prev === null) {
      if (v === null) continue;
      seedTotal += v;
      seedCount += 1;
      if (seedCount === length) {
        prev = seedTotal / length;
        out[i] = prev;
      }
      continue;
    }
    if (v === null) continue;
    prev = alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/** Wilder RSI over closes. Index 0..length are null until the seed lands. */
export function computeGainzRsi(bars: GainzBar[], length = 14): (number | null)[] {
  const gains: (number | null)[] = new Array(bars.length).fill(null);
  const losses: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = 1; i < bars.length; i++) {
    const delta = bars[i].close - bars[i - 1].close;
    gains[i] = Math.max(delta, 0);
    losses[i] = Math.max(-delta, 0);
  }
  const avgGain = rma(gains, length);
  const avgLoss = rma(losses, length);
  return bars.map((_, i) => {
    const up = avgGain[i];
    const down = avgLoss[i];
    if (up === null || down === null) return null;
    if (down === 0) return up === 0 ? null : 100;
    return 100 - 100 / (1 + up / down);
  });
}

function trueRange(bars: GainzBar[], i: number): number {
  const b = bars[i];
  if (i === 0) return b.high - b.low;
  const prevClose = bars[i - 1].close;
  return Math.max(
    b.high - b.low,
    Math.abs(b.high - prevClose),
    Math.abs(b.low - prevClose),
  );
}

/** Wilder ATR(14) over true range (first value at index length - 1). */
export function computeGainzAtr(bars: GainzBar[], length = 14): (number | null)[] {
  const tr = bars.map((_, i) => trueRange(bars, i));
  return rma(tr, length);
}

function roundUpTo(value: number, precision: number): number {
  const factor = Math.pow(10, precision);
  return Math.ceil(value * factor) / factor;
}

function rrrDistance(slDistance: number, rrr: GainzRrr): number {
  if (rrr === "2:3") return (slDistance / 2) * 3;
  if (rrr === "1:2") return 2 * slDistance;
  if (rrr === "1:4") return 4 * slDistance;
  return slDistance;
}

export type GainzDirection = "buy" | "sell";

export interface GainzSignal {
  /** Bar index inside the series the signal was computed on. */
  index: number;
  /** Candle open time in Unix seconds. */
  time: number;
  direction: GainzDirection;
  price: number;
  /** Price the marker anchors to (low for buys, high for sells). */
  labelPrice: number;
  rsi: number | null;
  atr: number | null;
  takeProfit: number | null;
  stopLoss: number | null;
}

export interface GainzIndicatorResult {
  signals: GainzSignal[];
  /** RSI(14) of the newest bar (null while warming up). */
  rsi: number | null;
  /** ATR(14) of the newest bar when the preset uses TP/SL. */
  atr: number | null;
}

/**
 * Scan the real candle series for BUY/SELL signals with one GainzAlgo preset.
 * The newest (possibly still-forming) bar is included, like the live chart.
 */
export function computeGainzIndicators(
  bars: GainzBar[],
  strategy: GainzStrategy,
): GainzIndicatorResult {
  const n = bars.length;
  if (n === 0) return { signals: [], rsi: null, atr: null };

  const rsiSeries = computeGainzRsi(bars, 14);
  const atrSeries = strategy.tpSl
    ? computeGainzAtr(bars, 14)
    : new Array<number | null>(n).fill(null);

  const signals: GainzSignal[] = [];
  const delta = strategy.candleDeltaLength;
  const sellRsiFloor = 100 - strategy.rsiThreshold;
  let lastSignal: GainzDirection | null = null;

  for (let f = 1; f < n; f++) {
    const prev = bars[f - 1];
    const cur = bars[f];
    const bullishEngulf =
      prev.close < prev.open &&
      cur.close > cur.open &&
      cur.close > prev.open;
    const bearishEngulf =
      prev.close > prev.open &&
      cur.close < cur.open &&
      cur.close < prev.open;
    if (!bullishEngulf && !bearishEngulf) continue;

    const tr = trueRange(bars, f);
    if (!(tr > 0)) continue;
    if (Math.abs(cur.close - cur.open) / tr <= strategy.csi) continue;

    const canCompare = f >= delta;
    const lowerClose = canCompare && cur.close < bars[f - delta].close;
    const higherClose = canCompare && cur.close > bars[f - delta].close;
    const rsi = rsiSeries[f];

    const buy: boolean =
      bullishEngulf &&
      rsi !== null &&
      rsi < strategy.rsiThreshold &&
      lowerClose &&
      (!strategy.noRepeat || lastSignal !== "buy");
    const sell: boolean =
      bearishEngulf &&
      rsi !== null &&
      rsi > sellRsiFloor &&
      higherClose &&
      (!strategy.noRepeat || lastSignal !== "sell");
    if (!buy && !sell) continue;

    const direction: GainzDirection = buy ? "buy" : "sell";
    lastSignal = direction;

    const atr = atrSeries[f];
    let takeProfit: number | null = null;
    let stopLoss: number | null = null;
    if (strategy.tpSl && atr !== null) {
      const slDistance = atr * strategy.tpSl.multiplier;
      const tpDistance = rrrDistance(slDistance, strategy.tpSl.rrr);
      const precision = strategy.tpSl.precision;
      if (buy) {
        takeProfit = roundUpTo(cur.close + tpDistance, precision);
        stopLoss = roundUpTo(cur.close - slDistance, precision);
      } else {
        takeProfit = roundUpTo(cur.close - tpDistance, precision);
        stopLoss = roundUpTo(cur.close + slDistance, precision);
      }
    }

    signals.push({
      index: f,
      time: cur.time,
      direction,
      price: cur.close,
      labelPrice: buy ? cur.low : cur.high,
      rsi,
      atr,
      takeProfit,
      stopLoss,
    });
  }

  return {
    signals,
    rsi: rsiSeries[n - 1] ?? null,
    atr: atrSeries[n - 1] ?? null,
  };
}
