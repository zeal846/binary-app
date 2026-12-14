import {
  TIMEFRAMES,
  TRADE_PAIR,
  getPairConfig,
  priceDecimals,
} from "@/convex/lib/constants";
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

/** Decimals a pair's price needs, taken from its own spread (1 pip -> 5 dp). */
const decimalsForSpread = priceDecimals;

const roundTo = (n: number, dp: number) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

/**
 * Common shape every market feed exposes to the terminal engine:
 * a candle history plus a way to advance/close the next candle.
 */
export interface MarketFeed {
  price: number;
  history: Candle[];
  seedHistory(count: number): Candle[];
  next(bias: TradeBias | null): Candle;
  /**
   * Age of the newest REAL quote in ms. Only a live feed has one — the
   * simulated feed leaves it undefined, so a stale check never blocks it.
   */
  quoteAgeMs?(now?: number): number;
}

/**
 * A real quote older than this is stale: the 2 s poller missed at least five
 * updates. The engine must not read or trade a frozen price.
 */
export const LIVE_QUOTE_STALE_MS = 10_000;

/**
 * Real-time feed built from live ticks (polled from the backend).
 *
 * `applyTick` ingests each polled price and accumulates intra-candle
 * extremes; `next()` closes a candle from those real ticks. Trade outcomes
 * in live mode are therefore decided by genuine market movement between
 * entry and expiry — no synthetic bias following.
 *
 * The feed is pair-aware: an FX pair rounds to its own spread decimals (5 dp
 * for a 1-pip pair), so a live EUR/USD price of 1.08502 does not collapse to
 * 1.09 in the chart or in the band guard's spread comparison.
 */
export class LiveFeed implements MarketFeed {
  price: number;
  history: Candle[] = [];
  readonly pair: string;
  private hi = -Infinity;
  private lo = Infinity;
  /** Time of the newest applied quote — drives the stale-quote guard. */
  private tickAt: number | null = null;
  private readonly round: (n: number) => number;
  private readonly jitter: number;

  constructor(startPrice: number, pair: string = TRADE_PAIR) {
    this.pair = pair;
    const cfg = getPairConfig(pair);
    this.round =
      pair === TRADE_PAIR
        ? round2
        : (n) => roundTo(n, decimalsForSpread(cfg.spread));
    // Gold keeps its ±1.1 seed window; an FX pair seeds inside its own
    // spread, because a $2.2 jitter would be 22 000 pips.
    this.jitter = pair === TRADE_PAIR ? 2.2 : cfg.spread * 6;
    this.price = this.round(startPrice);
  }

  seedHistory(count: number): Candle[] {
    // Fills the window around the current price so the chart is never empty
    // when the live feed starts; real ticks replace these seeds quickly.
    const now = Date.now();
    const base = this.price;
    this.history = [];
    for (let i = 0; i < count; i++) {
      const open = base + (Math.random() - 0.5) * this.jitter;
      const close = base + (Math.random() - 0.5) * this.jitter;
      this.history.push({
        time: now - (count - i) * 1000,
        open: this.round(open),
        high: this.round(Math.max(open, close)),
        low: this.round(Math.min(open, close)),
        close: this.round(close),
      });
    }
    this.price = this.history[this.history.length - 1]?.close ?? base;
    this.hi = this.price;
    this.lo = this.price;
    return this.history.slice();
  }

  /** Ingests a polled real price and tracks intra-candle extremes. */
  applyTick(p: number, t: number): void {
    this.price = this.round(p);
    this.hi = Math.max(this.hi, p);
    this.lo = Math.min(this.lo, p);
    this.tickAt = t;
  }

  /**
   * Age of the newest quote. Infinite before the first tick: seeded candles
   * are not a quote, so a live feed that has never polled reads as stale.
   */
  quoteAgeMs(now = Date.now()): number {
    if (this.tickAt == null) return Infinity;
    return Math.max(0, now - this.tickAt);
  }

  next(bias: TradeBias | null): Candle {
    // Live candles come from real ticks — trade bias intentionally ignored.
    void bias;
    const open =
      this.history.length > 0
        ? this.history[this.history.length - 1].close
        : this.price;
    const close = this.price;
    const high = this.round(
      Math.max(open, close, this.hi === -Infinity ? open : this.hi),
    );
    const low = this.round(
      Math.min(open, close, this.lo === Infinity ? open : this.lo),
    );
    const candle: Candle = {
      time: Date.now(),
      open: this.round(open),
      high,
      low,
      close: this.round(close),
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
 * Simulated OTC market — one pair at a time.
 *
 * This is a synthetic feed used to demonstrate the full trading workflow
 * (signals, entry, expiry, settlement, balances). When a high-confidence
 * signal is active, the next candle tends to follow it, which mirrors the
 * predictable demo conditions the terminal is designed for. It is NOT real
 * market data and is clearly labelled as a simulation in the UI.
 *
 * Gold keeps its original profile. Every other pair is quoted at its OWN base
 * price and sized by its own ATR table, so an FX pair moves in pips, not in
 * gold dollars — the band guard compares those candles with the pair's spread,
 * and gold candles against a 1-pip spread made that comparison meaningless.
 */
export class SimulatedMarket implements MarketFeed {
  price: number;
  readonly vol: number;
  readonly pair: string;
  history: Candle[] = [];
  private rng: () => number;
  private drift = 0;
  private targetDrift = 0;
  private readonly round: (n: number) => number;

  constructor(seed: number, timeframe: TimeframeId, pair: string = TRADE_PAIR) {
    this.rng = mulberry32(seed);
    this.pair = pair;
    const cfg = getPairConfig(pair);
    const index = Math.max(
      0,
      TIMEFRAMES.findIndex((t) => t.id === timeframe),
    );
    if (pair === TRADE_PAIR) {
      this.vol = TIMEFRAME_VOLATILITY[timeframe];
      this.round = round2;
      this.price = GOLD_START_PRICE + (this.rng() - 0.5) * 20;
    } else {
      this.vol = cfg.atrByTimeframe[index];
      const decimals = decimalsForSpread(cfg.spread);
      this.round = (n) => roundTo(n, decimals);
      this.price = this.round(cfg.basePrice * (1 + (this.rng() - 0.5) * 0.008));
    }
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

    const close = this.round(open + move);
    const high = this.round(Math.max(open, close) + this.rng() * vol * 0.45);
    const low = this.round(Math.min(open, close) - this.rng() * vol * 0.35);
    this.price = close;

    const candle: Candle = {
      time: Date.now(),
      open: this.round(open),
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
