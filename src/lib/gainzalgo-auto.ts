// Shared holder for the latest GainzAlgo buy/sell signal, published by the
// GainzAlgo chart and consumed by the terminal's auto-trade loop when
// GainzAlgo auto-trade is enabled. No signal is invented: the chart computes
// it from real GainzAlgo candles with the selected plugin rules.

export interface GainzAutoSignal {
  direction: "BUY" | "SELL";
  confidence: number;
  /** Candle open time of the signal in Unix seconds. */
  time: number;
  price?: number;
  rsi?: number | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
  /** Strategy/plugin id that produced the signal. */
  strategyId?: string;
}

let current: GainzAutoSignal | null = null;

export function setGainzAutoSignal(signal: GainzAutoSignal | null): void {
  current = signal;
}

export function getGainzAutoSignal(): GainzAutoSignal | null {
  return current;
}

/** True when the held signal is older than `maxAgeMs` milliseconds. */
export function isGainzAutoSignalStale(maxAgeMs: number): boolean {
  if (!current) return true;
  return Date.now() - current.time * 1000 > maxAgeMs;
}