"use node";

import { v } from "convex/values";
import { action } from "./_generated/server";
import { getPairConfig, priceDecimals } from "./lib/constants";

/**
 * Real-time price feed for the terminal's LIVE / DEMO market mode.
 *
 * Binary brokers (Pocket Option, Quotex, IQ Option, InstaForex, Exnova,
 * Deriv, Headway) expose no public market-data API, so the closest plausible
 * real-time proxy is the public spot quote for the active pair: XAU/USD (and
 * gold futures) for Gold OTC, and the pair's own Yahoo currency / crypto
 * symbol for every other pair. Fetching happens server-side (no CORS issues)
 * with keyless public endpoints; if none is reachable the action reports
 * ok:false and the client holds the last price instead of fabricating one.
 *
 * The quote is rounded to the pair's own spread decimals (5 dp for a 1-pip
 * FX pair), so a EUR/USD tick is never flattened to whole cents.
 */

const GOLD_PAIR = "Gold OTC";
const GOLD_API_URL = "https://api.gold-api.com/price/XAU";

function yahooChartUrl(symbol: string): string {
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d`;
}

async function fetchJson(url: string, timeoutMs = 7000): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "binary-ai-terminal/1.0" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Last regular-market price from a Yahoo chart response. */
async function yahooPrice(
  symbol: string,
): Promise<{ price: number; quoteAt?: number } | null> {
  const data = (await fetchJson(yahooChartUrl(symbol))) as {
    chart?: {
      result?: Array<{
        meta?: { regularMarketPrice?: number; regularMarketTime?: number };
      }>;
    };
  };
  const meta = data?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(price) || price <= 0) return null;
  const quoteAt = Number(meta?.regularMarketTime);
  return {
    price,
    quoteAt: Number.isFinite(quoteAt) && quoteAt > 0 ? quoteAt * 1000 : undefined,
  };
}

function roundTo(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/**
 * Pair-aware live quote — the terminal's DEMO and LIVE feeds both stream the
 * real price of the selected pair. Returns the pair and feed symbol it quoted
 * so the UI can show exactly what was streamed.
 */
export const liveFeed = action({
  args: { pair: v.optional(v.string()) },
  handler: async (_ctx, args) => {
    const pair = args.pair ?? GOLD_PAIR;
    const cfg = getPairConfig(pair);
    const round = (n: number) => roundTo(n, priceDecimals(cfg.spread));
    const base = { pair, symbol: cfg.feedSymbol, at: Date.now() };

    if (pair === GOLD_PAIR) {
      // Primary: gold-api.com — plain XAU spot, no key required.
      try {
        const data = (await fetchJson(GOLD_API_URL)) as { price?: number };
        const price = Number(data?.price);
        if (Number.isFinite(price) && price > 0) {
          return { ...base, ok: true, price: round(price), source: "gold-api" };
        }
      } catch {
        // fall through to the futures backup
      }
    }

    // Every pair (gold included, as its futures backup) quotes its own symbol.
    try {
      const q = await yahooPrice(cfg.feedSymbol);
      if (q) {
        return {
          ...base,
          ok: true,
          price: round(q.price),
          quoteAt: q.quoteAt,
          source: "yahoo",
        };
      }
    } catch {
      // endpoint down — report honestly below
    }

    return {
      ...base,
      ok: false,
      error: `No live quote for ${pair} (${cfg.feedSymbol}) right now.`,
    };
  },
});

/** Gold-only quote kept for older callers; the terminal uses `liveFeed`. */
export const liveGold = action({
  args: {},
  handler: async () => {
    // Primary: gold-api.com — plain XAU spot, no key required.
    try {
      const data = (await fetchJson(GOLD_API_URL)) as {
        name?: string;
        price?: number;
      };
      const price = Number(data?.price);
      if (Number.isFinite(price) && price > 0) {
        return {
          ok: true,
          price: Math.round(price * 100) / 100,
          at: Date.now(),
          source: "gold-api",
        };
      }
    } catch {
      // fall through to the backup
    }

    // Fallback: Yahoo Finance GC=F futures — last regular-market price.
    try {
      const q = await yahooPrice("GC=F");
      if (q) {
        return {
          ok: true,
          price: Math.round(q.price * 100) / 100,
          at: Date.now(),
          source: "yahoo",
        };
      }
    } catch {
      // both endpoints down
    }

    return {
      ok: false,
      error: "Both gold data endpoints are unreachable right now.",
    };
  },
});
