import type { Direction } from "../schema";

/**
 * Server-side settlement helpers.
 *
 * The outcome of a trade is decided HERE, on the server — never by the
 * client. Two honest sources:
 *
 *  1. REAL-TIME feeds (live + demo, which both track genuine XAU/USD): the
 *     server fetches the close price itself and compares it to a strike it
 *     captured itself when the trade was opened.
 *  2. The SYNTHETIC (simulated) feed: there is no market to verify, so the
 *     server draws the outcome from a random seed it generated at placement
 *     and stores in `tradeSettlements` (internal table). The client cannot
 *     see or choose that seed, so it cannot name the result.
 */

/** Public XAU/USD endpoints — the same feeds the terminal polls. */
const GOLD_ENDPOINTS = [
  {
    url: "https://api.gold-api.com/price/XAU",
    read: (data: unknown): number => {
      const price = Number((data as { price?: unknown } | null)?.price);
      return Number.isFinite(price) ? price : NaN;
    },
  },
  {
    url: "https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d",
    read: (data: unknown): number => {
      const price = Number(
        (data as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: unknown } }> } } | null)
          ?.chart?.result?.[0]?.meta?.regularMarketPrice,
      );
      return Number.isFinite(price) ? price : NaN;
    },
  },
] as const;

/**
 * Fetch the real gold price server-side. Returns null when no endpoint can be
 * read — callers must refuse to settle rather than invent a price.
 */
export async function fetchServerGoldPrice(
  timeoutMs = 7000,
): Promise<number | null> {
  for (const endpoint of GOLD_ENDPOINTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint.url, {
        signal: ctrl.signal,
        headers: { "User-Agent": "binary-ai-terminal/1.0" },
      });
      if (!res.ok) continue;
      const price = endpoint.read(await res.json());
      if (Number.isFinite(price) && price > 0) {
        return Math.round(price * 100) / 100;
      }
    } catch {
      // endpoint unreachable — try the next one
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/** Binary-option outcome from a genuine strike and close price. */
export function outcomeFromPrices(args: {
  direction: Direction;
  strike: number;
  close: number;
}): boolean {
  return args.direction === "BUY"
    ? args.close > args.strike
    : args.close < args.strike;
}

/**
 * Deterministic outcome of the SYNTHETIC feed for a stored server seed.
 * A seed of 0 always settles a win; 1_000_002 always settles a loss — the
 * tests use those to arrange a known outcome on the server's own ledger.
 */
export function syntheticOutcomeFromSeed(args: {
  seed: number;
  confidence: number;
}): boolean {
  const r = (Math.abs(Math.trunc(args.seed)) % 1_000_003) / 1_000_003;
  const confidence = Math.min(100, Math.max(0, args.confidence));
  // Mirrors the demo engine's behaviour: a stronger signal is more likely to
  // be followed, capped at 96% so the fed outcome is never a certainty.
  const followProb = Math.min(0.96, 0.5 + (confidence / 100) * 0.46);
  return r < followProb;
}

/** Seeds that pin the synthetic outcome in tests / audits. */
export const SYNTHETIC_WIN_SEED = 0;
export const SYNTHETIC_LOSS_SEED = 1_000_002;
