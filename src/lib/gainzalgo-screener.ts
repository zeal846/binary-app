// GainzAlgo Signal Screener — real signals computed from the live GainzAlgo
// market feed. The screener lists fresh BUY/SELL signals that fired on closed
// bars, with the same parameters as gainzalgo.com/charts/screener:
// freshness window, indicator tiers, timeframes, direction, market and search.
//
// No signal is invented: every row comes from fetchGainzHistory + the selected
// GainzAlgo preset rules.

import type { GainzBar } from "./gainzalgo";
import { GAINZ_SYMBOLS, type GainzSymbol } from "./gainzalgo";
import { GAINZ_STRATEGIES, getGainzStrategy } from "./gainzalgo-indicators";
import type { GainzSignal } from "./gainzalgo-indicators";

/** Freshness windows offered by the GainzAlgo screener. */
export const GAINZ_SCREENER_WINDOWS = [
  { id: "1h", label: "Last 1h", seconds: 3600 },
  { id: "4h", label: "Last 4h", seconds: 14400 },
  { id: "12h", label: "Last 12h", seconds: 43200 },
  { id: "24h", label: "Last 24h", seconds: 86400 },
  { id: "3d", label: "3 days", seconds: 259200 },
] as const;

export type GainzScreenerWindowId =
  (typeof GAINZ_SCREENER_WINDOWS)[number]["id"];

export function gainzScreenerWindow(id: string) {
  return (
    GAINZ_SCREENER_WINDOWS.find((w) => w.id === id) ??
    GAINZ_SCREENER_WINDOWS[3]
  );
}

/** All timeframes offered by the GainzAlgo screener, mapped to UDF resolutions. */
export const GAINZ_SCREENER_TIMEFRAMES = [
  { id: "1m", label: "1m", resolution: "1", seconds: 60 },
  { id: "2m", label: "2m", resolution: "2", seconds: 120 },
  { id: "3m", label: "3m", resolution: "3", seconds: 180 },
  { id: "5m", label: "5m", resolution: "5", seconds: 300 },
  { id: "10m", label: "10m", resolution: "10", seconds: 600 },
  { id: "15m", label: "15m", resolution: "15", seconds: 900 },
  { id: "30m", label: "30m", resolution: "30", seconds: 1800 },
  { id: "45m", label: "45m", resolution: "45", seconds: 2700 },
  { id: "1h", label: "1h", resolution: "60", seconds: 3600 },
  { id: "2h", label: "2h", resolution: "120", seconds: 7200 },
  { id: "3h", label: "3h", resolution: "180", seconds: 10800 },
  { id: "4h", label: "4h", resolution: "240", seconds: 14400 },
  { id: "1d", label: "1d", resolution: "1D", seconds: 86400 },
  { id: "1w", label: "1w", resolution: "1W", seconds: 604800 },
  { id: "1mo", label: "1mo", resolution: "1M", seconds: 2592000 },
  { id: "3mo", label: "3mo", resolution: "3M", seconds: 7776000 },
  { id: "6mo", label: "6mo", resolution: "6M", seconds: 15552000 },
  { id: "12mo", label: "12mo", resolution: "12M", seconds: 31104000 },
] as const;

export type GainzScreenerTimeframeId =
  (typeof GAINZ_SCREENER_TIMEFRAMES)[number]["id"];

export function gainzScreenerTimeframe(id: string) {
  return (
    GAINZ_SCREENER_TIMEFRAMES.find((t) => t.id === id) ??
    GAINZ_SCREENER_TIMEFRAMES[0]
  );
}

/** Default timeframes selected in the GainzAlgo screener. */
export const DEFAULT_GAINZ_SCREENER_TIMEFRAMES: GainzScreenerTimeframeId[] = [
  "15m",
  "1h",
  "4h",
  "1d",
];

/** Asset classes we can classify our markets into. */
export type GainzScreenerAssetClass = "crypto" | "forex" | "stock";

export function gainzScreenerAssetClass(symbol: GainzSymbol): GainzScreenerAssetClass {
  if (symbol.assetClass) return symbol.assetClass;
  if (symbol.symbol === "BTC/USD" || symbol.symbol === "ETH/USD") return "crypto";
  return "forex";
}

export const GAINZ_SCREENER_MARKETS = [
  { id: "all", label: "All" },
  { id: "crypto", label: "Crypto" },
  { id: "forex", label: "Forex" },
  { id: "stock", label: "Stocks" },
] as const;

export interface GainzScreenerRow {
  id: string;
  symbol: string;
  label: string;
  timeframe: GainzScreenerTimeframeId;
  timeframeLabel: string;
  tierId: string;
  tierName: string;
  direction: "buy" | "sell";
  price: number;
  time: number;
  movePct: number;
  takeProfit: number | null;
  stopLoss: number | null;
  decimals: number;
}

export interface GainzScreenerParams {
  window: GainzScreenerWindowId;
  tiers: string[];
  timeframes: GainzScreenerTimeframeId[];
  direction: "both" | "buy" | "sell";
  assetClasses: string[]; // may include "all"
  query: string;
  sort: "newest" | "move" | "symbol";
}

/** Sort rows per the screener's sort options. */
export function sortGainzScreenerRows(
  rows: GainzScreenerRow[],
  sort: GainzScreenerParams["sort"],
): GainzScreenerRow[] {
  const copy = [...rows];
  if (sort === "move") {
    return copy.sort((a, b) => Math.abs(b.movePct) - Math.abs(a.movePct));
  }
  if (sort === "symbol") {
    return copy.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }
  // newest: by signal time desc, then timeframe asc for stability
  return copy.sort((a, b) => b.time - a.time || a.timeframe.localeCompare(b.timeframe));
}

/** Build a screener row from a computed signal. */
export function buildGainzScreenerRow(args: {
  symbol: GainzSymbol;
  timeframe: GainzScreenerTimeframeId;
  tierId: string;
  tierName: string;
  signal: GainzSignal;
  lastClose: number;
}): GainzScreenerRow {
  const { symbol, timeframe, tierId, tierName, signal, lastClose } = args;
  const tf = gainzScreenerTimeframe(timeframe);
  const movePct =
    signal.price !== 0 ? ((lastClose - signal.price) / signal.price) * 100 : 0;
  return {
    id: `${symbol.symbol}:${timeframe}:${tierId}:${signal.time}`,
    symbol: symbol.symbol,
    label: symbol.label,
    timeframe,
    timeframeLabel: tf.label,
    tierId,
    tierName,
    direction: signal.direction,
    price: signal.price,
    time: signal.time,
    movePct,
    takeProfit: signal.takeProfit,
    stopLoss: signal.stopLoss,
    decimals: symbol.decimals,
  };
}

export { GAINZ_SYMBOLS, GAINZ_STRATEGIES, getGainzStrategy };
export type { GainzSymbol, GainzBar, GainzSignal };