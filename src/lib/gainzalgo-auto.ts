// Shared holder for the latest GainzAlgo buy/sell signal, published by the
// GainzAlgo chart and consumed by the terminal's auto-trade loop when
// GainzAlgo auto-trade is enabled. No signal is invented: the chart computes
// it from real GainzAlgo candles with the selected plugin rules.

export interface GainzAutoSignal {
  direction: "BUY" | "SELL";
  confidence: number;
  time: number;
}

let current: GainzAutoSignal | null = null;

export function setGainzAutoSignal(signal: GainzAutoSignal | null): void {
  current = signal;
}

export function getGainzAutoSignal(): GainzAutoSignal | null {
  return current;
}
