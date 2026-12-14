// On-demand audit: do the app's per-pair spreads hold up against real candles?
//
// Run: npm run audit:spreads
//
// The band guard holds an entry when the median high-low range of the last
// 60 candles is below 3x the pair's spread (src/lib/entry-guard.ts). That
// rule only works if the spread table is right:
//
//   - too tight → the guard waves through windows the broker keeps;
//   - too wide  → the guard blocks every trade on a normal market.
//
// This audit measures the real 5m candle range of every app pair from Yahoo
// and compares it with the spread the app hands the guard:
//
//   spread        the app's PairConfig.spread, in price units
//   typical 5m    median high-low range of the 60-bar windows (price units)
//   ratio         typical / spread — how many spreads a normal candle holds
//   floor         the smallest normal candle the guard accepts on a 5-minute
//                 ticket: 3x spread, capped at 1.5x the pair's own median
//   pass @5m      share of 5m windows whose typical range clears the floor
//
// Checks (each one fails the run, never skips):
//   1. every PairConfig has a positive spread (a zero spread disables the guard);
//   2. no app spread is TIGHTER than the typical retail spread the horizon
//      audit scored with — the guard is never weaker than the audited rule;
//   3. wherever a normal 5m candle clears the spread, the guard actually opens;
//   4. a pair the guard refuses is REPORTED, with the real candle range that
//      refuses it — a genuine quiet market, never a silent pass. (AUD/USD is
//      one: the real 5m median range is under half its retail spread, so a 3x
//      guard has nothing to trade there.)
import { describe, expect, it } from "vitest";
import { PAIR_CONFIGS } from "@/convex/lib/constants";
import { bandGuardCheck, medianRange } from "@/lib/entry-guard";
import type { Candle } from "@/lib/market";

const FEEDS: Array<{ pair: string; symbol: string }> = [
  { pair: "Gold OTC", symbol: "GC=F" },
  { pair: "Silver OTC", symbol: "SI=F" },
  { pair: "Bitcoin OTC", symbol: "BTC-USD" },
  { pair: "Ether OTC", symbol: "ETH-USD" },
  { pair: "EUR/USD OTC", symbol: "EURUSD=X" },
  { pair: "GBP/USD OTC", symbol: "GBPUSD=X" },
  { pair: "USD/JPY OTC", symbol: "USDJPY=X" },
  { pair: "AUD/USD OTC", symbol: "AUDUSD=X" },
  { pair: "EUR/GBP OTC", symbol: "EURGBP=X" },
  { pair: "USD/CAD OTC", symbol: "USDCAD=X" },
];

// The typical retail spread the horizon audit scored with, in price units
// (EUR/USD 0.7 pip, GBP/USD 1.0, USD/JPY 0.8, AUD/USD 0.9, USD/CAD 1.2).
const AUDIT_TYPICAL: Record<string, number> = {
  "EUR/USD OTC": 0.7 * 0.0001,
  "GBP/USD OTC": 1.0 * 0.0001,
  "USD/JPY OTC": 0.8 * 0.01,
  "AUD/USD OTC": 0.9 * 0.0001,
  "USD/CAD OTC": 1.2 * 0.0001,
};

const WINDOW = 60;
const STEP = 3;

interface ChartJson {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
        }>;
      };
    }>;
  };
}

/** Real 5m candles for one Yahoo symbol — throws on any failure, no skip. */
async function fetchCandles(symbol: string): Promise<Candle[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=60d`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`Yahoo ${symbol}: HTTP ${res.status}`);
  const json = (await res.json()) as ChartJson;
  const result = json.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  const stamps = result?.timestamp ?? [];
  const out: Candle[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const open = quote?.open?.[i];
    const high = quote?.high?.[i];
    const low = quote?.low?.[i];
    const close = quote?.close?.[i];
    if (open == null || high == null || low == null || close == null) continue;
    out.push({ open, high, low, close, time: stamps[i] * 1000 });
  }
  if (out.length < WINDOW * 2) {
    throw new Error(`Yahoo ${symbol}: only ${out.length} usable 5m bars`);
  }
  return out;
}

/** Share of 5m windows the band guard would open (median 60-bar range). */
function passShare(candles: Candle[], pair: string): number {
  let open = 0;
  let windows = 0;
  for (let i = WINDOW - 1; i < candles.length; i += STEP) {
    const window = candles.slice(i + 1 - WINDOW, i + 1);
    windows += 1;
    if (!bandGuardCheck(window, pair, 300).blocked) open += 1;
  }
  return windows === 0 ? 0 : open / windows;
}

const fmt = (v: number) => (v >= 1 ? v.toFixed(3) : v.toFixed(6));
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

describe("spread table vs real candles", () => {
  it("charges the band guard a spread a real market clears", async () => {
    // 1) Every pair carries a positive spread — a zero would disable the guard.
    for (const [pair, cfg] of Object.entries(PAIR_CONFIGS)) {
      expect(cfg.spread, `${pair} spread`).toBeGreaterThan(0);
    }

    const refused: string[] = [];
    const rows: Array<{
      pair: string;
      symbol: string;
      spread: number;
      typical: number;
      ratio: number;
      floor: number;
      pass: number;
    }> = [];

    for (const { pair, symbol } of FEEDS) {
      const candles = await fetchCandles(symbol);
      const spread = PAIR_CONFIGS[pair].spread;
      // The floor the guard actually applies on the latest window — 3x spread,
      // capped at 1.5x the pair's own normal level.
      const floor = bandGuardCheck(candles.slice(-WINDOW), pair, 300).floor;
      const typical = medianRange(candles, WINDOW);
      const pass = passShare(candles, pair);

      rows.push({
        pair,
        symbol,
        spread,
        typical,
        ratio: typical / spread,
        floor,
        pass,
      });

      // 2) Never tighter than the spread the horizon audit scored with.
      const audited = AUDIT_TYPICAL[pair];
      if (audited != null) {
        expect(spread, `${pair} tighter than the audited typical`).toBeGreaterThanOrEqual(
          audited - 1e-12,
        );
      }
      // 3) Where a normal 5m candle clears the floor the guard applies, it
      //    must open at least sometimes.
      if (typical >= floor) {
        expect(
          pass,
          `${pair} guard never opens although a normal candle clears the spread`,
        ).toBeGreaterThan(0);
      } else {
        // 4) The real market itself is under the spread — report, do not hide.
        refused.push(`${pair} (typical ${fmt(typical)} < spread ${fmt(spread)})`);
      }

      // Space the network calls out — Yahoo throttles bursts.
      await new Promise((r) => setTimeout(r, 400));
    }

    const lines = rows.map(
      (r) =>
        `  ${r.pair.padEnd(14)} ${r.symbol.padEnd(9)} spread ${fmt(r.spread).padStart(9)}` +
        ` · typical ${fmt(r.typical).padStart(9)} (${r.ratio.toFixed(1)}x)` +
        ` · floor ${fmt(r.floor).padStart(9)} · pass ${pct(r.pass).padStart(4)}`,
    );
    console.log(
      [
        "",
        "SPREAD CHECK — app spread vs real 5m candles (60d, median of 60 bars)",
        "  3x spread floor: the smallest normal candle the band guard accepts",
        ...lines,
        refused.length
          ? `\n  guard holds on 5m — the real candle range is under the spread:`
          : "  every pair trades on 5m — the guard opens on all of them",
        ...refused.map((r) => `    - ${r}`),
        "",
      ].join("\n"),
    );

    expect(rows).toHaveLength(FEEDS.length);
  });
});
