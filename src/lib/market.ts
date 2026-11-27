import { TRADE_PAIR } from "@/convex/lib/constants";
import type { TimeframeId } from "@/convex/lib/constants";

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Direction bias applied to the next simulated candle. */
export interface TradeBias {
  direction: "BUY" | "SELL";
  confidence: number;
}

export const GOLD_START_PRICE = 2364.85;

/** Per-timeframe price volatility (gold OTC, USD per candle). */
export const TIMEFRAME_VOLATILITY: Record<TimeframeId, number> = {
  "10s": 0.6,
  "30s": 1.05,
  "1m": 1.7,
  "3m": 3.0,
  "5m": 4.1,
  "10m": 5.8,
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Common shape every market feed exposes to the terminal engine:
 * a candle history plus a way to advance/close the next candle.
 */
export interface MarketFeed {
  price: number;
  history: Candle[];
  seedHistory(count: number): Candle[];
  next(bias: TradeBias | null): Candle;
}

/**
 * Real-time feed built from live XAU/USD ticks (polled from the backend).
 *
 * `applyTick` ingests each polled price and accumulates intra-candle
 * extremes; `next()` closes a candle from those real ticks. Trade outcomes
 * in live mode are therefore decided by genuine market movement between
 * entry and expiry — no synthetic bias following.
 */
export class LiveFeed implements MarketFeed {
  price: number;
  history: Candle[] = [];
  private hi = -Infinity;
  private lo = Infinity;

  constructor(startPrice: number) {
    this.price = round2(startPrice);
  }

  seedHistory(count: number): Candle[] {
    // Fills the window around the current price so the chart is never empty
    // when the live feed starts; real ticks replace these seeds quickly.
    const now = Date.now();
    const base = this.price;
    this.history = [];
    for (let i = 0; i < count; i++) {
      const jitter = (Math.random() - 0.5) * 2.2;
      const open = base + jitter;
      const close = base + (Math.random() - 0.5) * 2.2;
      this.history.push({
        time: now - (count - i) * 1000,
        open: round2(open),
        high: round2(Math.max(open, close)),
        low: round2(Math.min(open, close)),
        close: round2(close),
      });
    }
    this.price = this.history[this.history.length - 1]?.close ?? base;
    this.hi = this.price;
    this.lo = this.price;
    return this.history.slice();
  }

  /** Ingests a polled real price and tracks intra-candle extremes. */
  applyTick(p: number, t: number): void {
    this.price = p;
    this.hi = Math.max(this.hi, p);
    this.lo = Math.min(this.lo, p);
    // Tick timestamp kept for future per-tick analytics; not needed for candles.
    void t;
  }

  next(bias: TradeBias | null): Candle {
    // Live candles come from real ticks — trade bias intentionally ignored.
    void bias;
    const open =
      this.history.length > 0
        ? this.history[this.history.length - 1].close
        : this.price;
    const close = this.price;
    const high = round2(
      Math.max(open, close, this.hi === -Infinity ? open : this.hi),
    );
    const low = round2(
      Math.min(open, close, this.lo === Infinity ? open : this.lo),
    );
    const candle: Candle = {
      time: Date.now(),
      open: round2(open),
      high,
      low,
      close: round2(close),
    };
    this.history.push(candle);
    if (this.history.length > 400) this.history.shift();
    // Reset intra-candle extremes for the next candle.
    this.hi = close;
    this.lo = close;
    return candle;
  }
}

/**
 * Simulated OTC gold market.
 *
 * This is a synthetic feed used to demonstrate the full trading workflow
 * (signals, entry, expiry, settlement, balances). When a high-confidence
 * signal is active, the next candle tends to follow it, which mirrors the
 * predictable demo conditions the terminal is designed for. It is NOT real
 * market data and is clearly labelled as a simulation in the UI.
 */
export class SimulatedMarket implements MarketFeed {
  price: number;
  readonly vol: number;
  history: Candle[] = [];
  private rng: () => number;
  private drift = 0;
  private targetDrift = 0;

  constructor(seed: number, timeframe: TimeframeId) {
    this.rng = mulberry32(seed);
    this.vol = TIMEFRAME_VOLATILITY[timeframe];
    this.price = GOLD_START_PRICE + (this.rng() - 0.5) * 20;
  }

  seedHistory(count: number): Candle[] {
    this.history = [];
    // next() appends its own candle — do not push the return value again,
    // otherwise every seed candle would be duplicated in the window.
    for (let i = 0; i < count; i++) this.next(null);
    return this.history.slice();
  }

  next(bias: TradeBias | null): Candle {
    const open = this.price;
    const vol = this.vol;
    let move: number;

    if (bias && bias.confidence >= 50) {
      const followProb = Math.min(0.96, 0.5 + (bias.confidence / 100) * 0.46);
      const follow = this.rng() < followProb;
      const strength = vol * (0.35 + (bias.confidence / 100) * 1.05);
      const dir = bias.direction === "BUY" ? 1 : -1;
      move = (follow ? dir : -dir) * strength * (0.55 + this.rng() * 0.9);
      this.drift = this.drift * 0.6 + dir * strength * 0.4;
    } else {
      if (this.rng() < 0.05) this.targetDrift = (this.rng() - 0.5) * vol * 1.5;
      this.drift = this.drift * 0.82 + this.targetDrift * 0.18;
      move = this.drift + (this.rng() - 0.5) * vol * 1.7;
    }

    const close = round2(open + move);
    const high = round2(Math.max(open, close) + this.rng() * vol * 0.45);
    const low = round2(Math.min(open, close) - this.rng() * vol * 0.35);
    this.price = close;

    const candle: Candle = {
      time: Date.now(),
      open: round2(open),
      high,
      low,
      close,
    };
    this.history.push(candle);
    if (this.history.length > 400) this.history.shift();
    return candle;
  }
}

export const pairLabel = TRADE_PAIR;
