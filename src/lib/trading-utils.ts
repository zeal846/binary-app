import { MAX_PAYOUT_PCT, MIN_PAYOUT_PCT, getPairConfig } from "@/convex/lib/constants";

/** Consensus strategies — every one requires ≥ 90% consensus (no gambling). */
export const STRATEGIES = [
  {
    id: "AGGRESSIVE",
    label: "Aggressive",
    threshold: 90,
    hint: "Enters as soon as consensus clears 90%",
  },
  {
    id: "BALANCED",
    label: "Balanced",
    threshold: 93,
    hint: "Waits for a firm ≥93% consensus",
  },
  {
    id: "PRECISION",
    label: "Precision",
    threshold: 96,
    hint: "Only near-unanimous 96%+ consensus",
  },
] as const;

export type StrategyId = (typeof STRATEGIES)[number]["id"];

export const DEFAULT_STRATEGY: StrategyId = "AGGRESSIVE";

export type Direction = "BUY" | "SELL";

export const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatUsd(n: number, opts?: { sign?: boolean }): string {
  const abs = Math.abs(n);
  const base = usd.format(abs);
  if (!opts?.sign) return base;
  if (n > 0) return `+${base}`;
  if (n < 0) return `−${base}`;
  return base;
}

export function formatPrice(n: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

export function formatCountdown(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s >= 60) {
    const m = Math.floor(s / 60);
    return `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  }
  return `${s.toFixed(1)}s`;
}

/** Payout % scales with expiry: 10s → 80% … 10m → 90%.
 *  When a pairId is provided, uses that pair's specific payout curve. */
export function payoutForTimeframeIndex(index: number, pairId?: string): number {
  if (pairId) {
    const cfg = getPairConfig(pairId);
    const i = Math.min(Math.max(0, Math.round(index)), cfg.payoutsByTimeframe.length - 1);
    return cfg.payoutsByTimeframe[i];
  }
  const maxIndex = 5;
  return MIN_PAYOUT_PCT + Math.round(((MAX_PAYOUT_PCT - MIN_PAYOUT_PCT) * index) / maxIndex);
}

export function clockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Compact relative timestamp: "just now", "12s ago", "3m ago", "2h ago", "4d ago". */
export function formatTimeAgo(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  if (diff < 5_000) return "just now";
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * Decide whether a binary option settles in the money.
 *
 * Live mode: the outcome follows the REAL price against the entry strike
 * (close > entry for BUY, close < entry for SELL) — genuine market movement
 * between entry and expiry, no synthetic bias. Simulated mode keeps the
 * demo engine's behaviour: the generated outcome candle decides.
 */
export function decideBinaryOutcome(opts: {
  live: boolean;
  direction: Direction;
  entryPrice?: number | null;
  outcomeOpen: number;
  outcomeClose: number;
}): boolean {
  if (opts.live && typeof opts.entryPrice === "number") {
    return opts.direction === "BUY"
      ? opts.outcomeClose > opts.entryPrice
      : opts.outcomeClose < opts.entryPrice;
  }
  return opts.outcomeClose > opts.outcomeOpen
    ? opts.direction === "BUY"
    : opts.direction === "SELL";
}
