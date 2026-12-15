// GainzAlgo live chart data — real market candles from gainzalgo.com/charts.
//
// GainzAlgo publishes a TradingView-style UDF history feed for its charts
// (`/api/charts/udf/history`). The browser reads it through the same-origin
// `/api/gz/*` proxy (Vite dev proxy + Sites worker) because the upstream feed
// does not send CORS headers. No candle is generated or invented here: every
// bar comes straight from the GainzAlgo feed.

export const GAINZ_INTERVALS = [
  { id: "1m", label: "1m", resolution: "1", seconds: 60 },
  { id: "2m", label: "2m", resolution: "2", seconds: 120 },
  { id: "3m", label: "3m", resolution: "3", seconds: 180 },
  { id: "5m", label: "5m", resolution: "5", seconds: 300 },
  { id: "10m", label: "10m", resolution: "10", seconds: 600 },
  { id: "15m", label: "15m", resolution: "15", seconds: 900 },
  { id: "30m", label: "30m", resolution: "30", seconds: 1800 },
  { id: "1h", label: "1h", resolution: "60", seconds: 3600 },
] as const;

export type GainzIntervalId = (typeof GAINZ_INTERVALS)[number]["id"];

export function gainzInterval(id: GainzIntervalId) {
  return GAINZ_INTERVALS.find((i) => i.id === id) ?? GAINZ_INTERVALS[0];
}

export type GainzAssetClass = "crypto" | "forex" | "stock";

export interface GainzSymbol {
  /** Symbol requested from the GainzAlgo UDF feed. */
  symbol: string;
  /** The terminal pair this market represents. */
  pair: string;
  label: string;
  /** Display decimals for prices on this market. */
  decimals: number;
  /** Asset class used by the screener filters. */
  assetClass?: GainzAssetClass;
}

/** Terminal pairs mapped onto the real markets GainzAlgo quotes. */
export const GAINZ_SYMBOLS: readonly GainzSymbol[] = [
  { symbol: "XAU/USD", pair: "Gold OTC", label: "Gold · XAU/USD", decimals: 2 },
  { symbol: "EUR/USD", pair: "EUR/USD OTC", label: "EUR/USD", decimals: 5 },
  { symbol: "GBP/USD", pair: "GBP/USD OTC", label: "GBP/USD", decimals: 5 },
  { symbol: "USD/JPY", pair: "USD/JPY OTC", label: "USD/JPY", decimals: 3 },
  { symbol: "AUD/USD", pair: "AUD/USD OTC", label: "AUD/USD", decimals: 5 },
  { symbol: "BTC/USD", pair: "Bitcoin OTC", label: "Bitcoin · BTC/USD", decimals: 2, assetClass: "crypto" },
  { symbol: "ETH/USD", pair: "Ether OTC", label: "Ether · ETH/USD", decimals: 2, assetClass: "crypto" },
  { symbol: "EUR/GBP", pair: "EUR/GBP OTC", label: "EUR/GBP", decimals: 5 },
  { symbol: "USD/CAD", pair: "USD/CAD OTC", label: "USD/CAD", decimals: 5 },
  { symbol: "XAG/USD", pair: "Silver OTC", label: "Silver · XAG/USD", decimals: 3, assetClass: "forex" },
  // 10 profitable large-cap stocks quoted by the GainzAlgo feed.
  { symbol: "NVDA", pair: "NVDA", label: "Nvidia · NVDA", decimals: 2, assetClass: "stock" },
  { symbol: "AAPL", pair: "AAPL", label: "Apple · AAPL", decimals: 2, assetClass: "stock" },
  { symbol: "MSFT", pair: "MSFT", label: "Microsoft · MSFT", decimals: 2, assetClass: "stock" },
  { symbol: "AMZN", pair: "AMZN", label: "Amazon · AMZN", decimals: 2, assetClass: "stock" },
  { symbol: "META", pair: "META", label: "Meta · META", decimals: 2, assetClass: "stock" },
  { symbol: "TSLA", pair: "TSLA", label: "Tesla · TSLA", decimals: 2, assetClass: "stock" },
  { symbol: "AMD", pair: "AMD", label: "AMD · AMD", decimals: 2, assetClass: "stock" },
  { symbol: "GOOGL", pair: "GOOGL", label: "Alphabet · GOOGL", decimals: 2, assetClass: "stock" },
  { symbol: "JPM", pair: "JPM", label: "JPMorgan · JPM", decimals: 2, assetClass: "stock" },
  { symbol: "NFLX", pair: "NFLX", label: "Netflix · NFLX", decimals: 2, assetClass: "stock" },
];

export const DEFAULT_GAINZ_SYMBOL = "XAU/USD";

export function gainzSymbol(symbol: string): GainzSymbol | null {
  return GAINZ_SYMBOLS.find((s) => s.symbol === symbol) ?? null;
}

/** Map a terminal pair (e.g. "Gold OTC") to its GainzAlgo market symbol. */
export function gainzSymbolForPair(pair?: string): string {
  if (pair) {
    const hit = GAINZ_SYMBOLS.find((s) => s.pair === pair);
    if (hit) return hit.symbol;
  }
  return DEFAULT_GAINZ_SYMBOL;
}

export interface GainzBar {
  /** Candle open time in Unix seconds (UDF convention). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface GainzHistoryPayload {
  s?: unknown;
  t?: unknown;
  o?: unknown;
  h?: unknown;
  l?: unknown;
  c?: unknown;
  v?: unknown;
  errmsg?: unknown;
}

export interface GainzHistoryUrlOptions {
  symbol: string;
  resolution: string;
  countback: number;
  /** Pass true to request the latest forming bar (live poll). */
  live?: boolean;
  /** Override the "to" timestamp in seconds (defaults to now). */
  to?: number;
}

/** Build the same-origin UDF history URL used by the GainzAlgo proxy. */
export function gainzHistoryUrl({
  symbol,
  resolution,
  countback,
  live = false,
  to,
}: GainzHistoryUrlOptions): string {
  const end = to ?? Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({
    symbol,
    resolution,
    to: String(end),
    countback: String(countback),
  });
  if (live) params.set("live", "1");
  return `/api/gz/history?${params.toString()}`;
}

/**
 * Parse a GainzAlgo UDF history payload into bars. Returns [] for "no_data"
 * and throws for anything malformed so the UI never charts invented data.
 */
export function parseGainzHistory(payload: unknown): GainzBar[] {
  if (!payload || typeof payload !== "object") {
    throw new Error("GainzAlgo feed returned an invalid response.");
  }
  const p = payload as GainzHistoryPayload;
  if (p.s === "no_data") return [];
  if (p.s !== "ok") {
    throw new Error(
      typeof p.errmsg === "string" && p.errmsg.length > 0
        ? p.errmsg
        : "GainzAlgo feed returned an error.",
    );
  }
  const { t, o, h, l, c, v } = p;
  if (
    !Array.isArray(t) ||
    !Array.isArray(o) ||
    !Array.isArray(h) ||
    !Array.isArray(l) ||
    !Array.isArray(c)
  ) {
    throw new Error("GainzAlgo feed returned incomplete candles.");
  }
  const n = t.length;
  if (n === 0) return [];
  if (
    o.length !== n ||
    h.length !== n ||
    l.length !== n ||
    c.length !== n ||
    (Array.isArray(v) && v.length !== n)
  ) {
    throw new Error("GainzAlgo feed returned misaligned candle columns.");
  }
  const vols = Array.isArray(v) ? v : [];
  const byTime = new Map<number, GainzBar>();
  for (let i = 0; i < n; i++) {
    const time = Number(t[i]);
    const open = Number(o[i]);
    const high = Number(h[i]);
    const low = Number(l[i]);
    const close = Number(c[i]);
    if (![time, open, high, low, close].every(Number.isFinite)) {
      throw new Error("GainzAlgo feed returned a non-numeric candle.");
    }
    const volume = Number(vols[i]);
    byTime.set(time, {
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Merge a live poll into the loaded series. Bars with the same timestamp are
 * replaced by the newer version (the forming candle updates in place) and new
 * timestamps are appended.
 */
export function mergeGainzBars(existing: GainzBar[], incoming: GainzBar[]): GainzBar[] {
  if (incoming.length === 0) return existing;
  const byTime = new Map<number, GainzBar>();
  for (const b of existing) byTime.set(b.time, b);
  for (const b of incoming) byTime.set(b.time, b);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export interface FetchGainzHistoryOptions extends GainzHistoryUrlOptions {
  signal?: AbortSignal;
}

/** Fetch real candles from the GainzAlgo feed through the same-origin proxy. */
export async function fetchGainzHistory({
  signal,
  ...options
}: FetchGainzHistoryOptions): Promise<GainzBar[]> {
  let res: Response;
  try {
    res = await fetch(gainzHistoryUrl(options), {
      signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") throw e;
    throw new Error("Cannot reach the GainzAlgo feed.");
  }
  if (!res.ok) {
    throw new Error(`GainzAlgo feed returned HTTP ${res.status}.`);
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new Error("GainzAlgo feed returned invalid JSON.");
  }
  return parseGainzHistory(payload);
}

/** Format a price with the market's decimals. */
export function formatGainzPrice(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
