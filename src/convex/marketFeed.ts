"use node";

import { action } from "./_generated/server";

/**
 * Real-time gold spot/price feed for the terminal's LIVE market mode.
 *
 * Binary brokers (Pocket Option, Quotex, IQ Option, InstaForex, Exnova,
 * Deriv, Headway) expose no public market-data API, so the closest plausible
 * real-time proxy for the Gold OTC feed is XAU/USD spot. Fetching happens
 * server-side (no CORS issues) with two keyless public endpoints as primary
 * and fallback; if both are unreachable the action reports ok:false and the
 * client holds the last price instead of fabricating one.
 */

const GOLD_API_URL = "https://api.gold-api.com/price/XAU";
const YAHOO_CHART_URL =
  "https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d";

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

export const liveGold = action({
  args: {},
  handler: async () => {
    // Primary: gold-api.com — plain XAU spot, no key required.
    try {
      const data = (await fetchJson(GOLD_API_URL)) as {
        name?: string;
        price?: number;
        updatedAt?: number;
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
      const data = (await fetchJson(YAHOO_CHART_URL)) as {
        chart?: {
          result?: Array<{ meta?: { regularMarketPrice?: number } }>;
        };
      };
      const price = Number(data?.chart?.result?.[0]?.meta?.regularMarketPrice);
      if (Number.isFinite(price) && price > 0) {
        return {
          ok: true,
          price: Math.round(price * 100) / 100,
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
