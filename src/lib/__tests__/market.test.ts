import { describe, expect, it } from "vitest";
import {
  GOLD_START_PRICE,
  LiveFeed,
  SimulatedMarket,
  TIMEFRAME_VOLATILITY,
  pairLabel,
} from "@/lib/market";
import type { Candle } from "@/lib/market";
import {
  MAX_LEDGER_BALANCE,
  PAIR_CONFIGS,
  TIMEFRAMES,
  normalizeBalance,
  priceDecimals,
} from "@/convex/lib/constants";

describe("constants", () => {
  it("starts gold at the configured OTC reference price", () => {
    expect(GOLD_START_PRICE).toBe(2364.85);
  });

  it("exposes the tradable pair label", () => {
    expect(pairLabel).toBe("Gold OTC");
  });

  it("normalizes user-entered broker balances (round + clamp)", () => {
    expect(normalizeBalance(250.5)).toBe(250.5);
    expect(normalizeBalance(99.999)).toBe(100);
    expect(normalizeBalance(-5)).toBe(0);
    expect(normalizeBalance(0)).toBe(0);
    expect(normalizeBalance(Number.NaN)).toBe(0);
    expect(normalizeBalance(99_999_999)).toBe(MAX_LEDGER_BALANCE);
  });

  it("defines positive volatility for every timeframe, increasing with expiry", () => {
    const values = TIMEFRAMES.map((tf) => TIMEFRAME_VOLATILITY[tf.id]);
    for (const v of values) {
      expect(v).toBeGreaterThan(0);
    }
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1]);
    }
  });
});

describe("SimulatedMarket", () => {
  it("is deterministic for a given seed", () => {
    const a = new SimulatedMarket(12345, "1m").seedHistory(64);
    const b = new SimulatedMarket(12345, "1m").seedHistory(64);
    // Compare the OHLC path only — candle `time` is wall-clock (Date.now())
    // and can differ by a millisecond between the two runs.
    const strip = (c: Candle[]) => c.map((x) => [x.open, x.high, x.low, x.close]);
    expect(strip(a)).toEqual(strip(b));
  });

  it("produces different paths for different seeds", () => {
    const a = new SimulatedMarket(111, "1m").seedHistory(64);
    const b = new SimulatedMarket(222, "1m").seedHistory(64);
    expect(a).not.toEqual(b);
  });

  it("keeps candles well-formed and prices in a sane range", () => {
    const m = new SimulatedMarket(777, "5m");
    const candles = m.seedHistory(64);
    expect(candles).toHaveLength(64);
    for (const c of candles) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
      expect(c.high).toBeGreaterThanOrEqual(c.low);
      // A 64-candle walk at 5m volatility drifts by up to ~±150 — anything
      // beyond this would indicate a broken price/NaN, not a legit move.
      expect(Math.abs(c.close - GOLD_START_PRICE)).toBeLessThan(200);
    }
  });

  it("follows a high-confidence bias more often than not", () => {
    const m = new SimulatedMarket(42, "1m");
    m.seedHistory(8);
    let up = 0;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const c = m.next({ direction: "BUY", confidence: 96 });
      if (c.close > c.open) up++;
    }
    expect(up).toBeGreaterThan(N * 0.7);
  });

  it("caps its history at 400 candles", () => {
    const m = new SimulatedMarket(9, "10s");
    m.seedHistory(64);
    for (let i = 0; i < 500; i++) m.next(null);
    expect(m.history.length).toBeLessThanOrEqual(400);
  });

  it("is deterministic under an active bias sequence", () => {
    const run = () => {
      const m = new SimulatedMarket(99, "3m");
      m.seedHistory(8);
      const out: number[][] = [];
      for (let i = 0; i < 40; i++) {
        const c = m.next({ direction: i % 2 ? "BUY" : "SELL", confidence: 92 });
        out.push([c.open, c.high, c.low, c.close]);
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it("ignores low-confidence bias below the 50 threshold", () => {
    const m = new SimulatedMarket(7, "1m");
    m.seedHistory(8);
    let up = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
      const c = m.next({ direction: "BUY", confidence: 10 });
      if (c.close > c.open) up++;
    }
    // With the bias ignored the walk is ~50/50. A bias-following market at
    // confidence 10 would clear 70%+ (see the 96-confidence test), so a
    // 30–70% band proves the low-confidence path is not directionally biased.
    expect(up).toBeGreaterThan(N * 0.3);
    expect(up).toBeLessThan(N * 0.7);
  });

  it("chains candle opens to the previous close", () => {
    const m = new SimulatedMarket(5, "1m");
    m.seedHistory(10);
    const c = m.next({ direction: "SELL", confidence: 99 });
    expect(c.open).toBe(m.history[m.history.length - 2].close);
  });

  it("quotes an FX pair at its own price, in pips (not gold dollars)", () => {
    const candles = new SimulatedMarket(31, "1m", "EUR/USD OTC").seedHistory(64);
    const closes = candles.map((c) => c.close);
    // Around the 1.0850 base price, never around gold.
    for (const close of closes) {
      expect(Math.abs(close - 1.085)).toBeLessThan(0.03);
    }
    // A 1m EUR/USD candle is a few pips, not a dollar: 5-decimal quotes.
    const ranges = candles.map((c) => c.high - c.low).sort((a, b) => a - b);
    const median = ranges[Math.floor(ranges.length / 2)];
    expect(median).toBeGreaterThan(0.00002);
    expect(median).toBeLessThan(0.002);
    for (const c of candles) {
      expect(Math.abs(c.close * 1e5 - Math.round(c.close * 1e5))).toBeLessThan(1e-6);
    }
  });

  it("sizes a JPY pair in pip decimals and a crypto pair at its own price", () => {
    const jpy = new SimulatedMarket(3, "1m", "USD/JPY OTC").seedHistory(32);
    const lastJpy = jpy[jpy.length - 1].close;
    expect(Math.abs(lastJpy - 149.5)).toBeLessThan(1);
    // 3-decimal quotes for a JPY pair.
    expect(Math.abs(lastJpy * 1e3 - Math.round(lastJpy * 1e3))).toBeLessThan(1e-6);

    const btc = new SimulatedMarket(4, "5m", "Bitcoin OTC").seedHistory(32);
    const lastBtc = btc[btc.length - 1].close;
    expect(Math.abs(lastBtc - 64500)).toBeLessThan(3000);
  });
});

describe("LiveFeed", () => {
  it("ingests ticks into the running price", () => {
    const feed = new LiveFeed(GOLD_START_PRICE);
    feed.applyTick(2450.5, Date.now());
    expect(feed.price).toBe(2450.5);
  });

  it("reports quote age and reads stale before the first tick", () => {
    const feed = new LiveFeed(GOLD_START_PRICE);
    feed.seedHistory(8);
    // Seeded candles are not a quote.
    expect(feed.quoteAgeMs(Date.now())).toBe(Infinity);
    feed.applyTick(2400.5, 1000);
    expect(feed.quoteAgeMs(4000)).toBe(3000);
    expect(feed.quoteAgeMs(500)).toBe(0);
  });

  it("closes a candle from the tick price, chaining the open", () => {
    const feed = new LiveFeed(GOLD_START_PRICE);
    feed.seedHistory(3);
    const lastClose = feed.history[feed.history.length - 1].close;
    feed.applyTick(2370.25, Date.now());
    const candle = feed.next(null);
    expect(candle.close).toBe(2370.25);
    expect(candle.open).toBe(lastClose);
    expect(feed.history[feed.history.length - 1]).toEqual(candle);
  });

  it("caps its history at 400 candles", () => {
    const feed = new LiveFeed(GOLD_START_PRICE);
    feed.seedHistory(64);
    for (let i = 0; i < 500; i++) {
      feed.applyTick(GOLD_START_PRICE + (i % 10), Date.now());
      feed.next(null);
    }
    expect(feed.history.length).toBeLessThanOrEqual(400);
  });

  it("aggregates intra-candle extremes from every tick since the last candle", () => {
    const feed = new LiveFeed(GOLD_START_PRICE);
    feed.seedHistory(1);
    feed.applyTick(2400.0, 1);
    feed.applyTick(2420.5, 2);
    feed.applyTick(2355.25, 3);
    feed.applyTick(2410.1, 4);
    const candle = feed.next(null);
    expect(candle.high).toBe(2420.5);
    expect(candle.low).toBe(2355.25);
    expect(candle.close).toBe(2410.1);
    expect(candle.open).toBe(feed.history[feed.history.length - 2].close);
  });

  it("resets intra-candle extremes when a candle closes", () => {
    const feed = new LiveFeed(2400);
    feed.seedHistory(2);
    feed.applyTick(2500, 1);
    feed.applyTick(2350, 2);
    feed.next(null); // closes at 2350 with high 2500 / low 2350
    feed.applyTick(2400, 3);
    const candle = feed.next(null);
    // The previous candle's 2500 high must not leak into this candle window.
    expect(candle.high).toBe(2400);
    expect(candle.low).toBe(2350);
    expect(candle.close).toBe(2400);
  });

  it("seedHistory fills the window with well-formed candles around the price", () => {
    const feed = new LiveFeed(2360);
    const candles = feed.seedHistory(64);
    expect(candles).toHaveLength(64);
    for (const c of candles) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
      // Seeds are jittered ±1.1 around the base price.
      expect(Math.abs(c.open - 2360)).toBeLessThanOrEqual(1.1);
      expect(Math.abs(c.close - 2360)).toBeLessThanOrEqual(1.1);
    }
    expect(feed.price).toBe(candles[candles.length - 1].close);
  });

  it("rounds prices to two decimals", () => {
    const feed = new LiveFeed(2364.859);
    expect(feed.price).toBe(2364.86);
    feed.applyTick(2400.5, Date.now());
    expect(feed.price).toBe(2400.5);
    const c = feed.next(null);
    for (const v of [c.open, c.high, c.low, c.close]) {
      expect(Math.round(v * 100) / 100).toBe(v);
    }
  });

  it("keeps an FX quote in its own decimals (5 dp for a 1-pip pair)", () => {
    const feed = new LiveFeed(1.085, "EUR/USD OTC");
    expect(feed.pair).toBe("EUR/USD OTC");
    feed.seedHistory(8);
    feed.applyTick(1.08502, 1);
    expect(feed.price).toBe(1.08502);
    const c = feed.next(null);
    expect(c.close).toBe(1.08502);
    // A seed window for FX must stay inside a few pips, not gold dollars.
    for (const candle of feed.history) {
      expect(Math.abs(candle.close - 1.08502)).toBeLessThan(0.01);
    }
  });

  it("gives every pair its own live-feed symbol", () => {
    expect(PAIR_CONFIGS["EUR/USD OTC"].feedSymbol).toBe("EURUSD=X");
    expect(PAIR_CONFIGS["USD/JPY OTC"].feedSymbol).toBe("USDJPY=X");
    expect(PAIR_CONFIGS["Gold OTC"].feedSymbol).toBe("GC=F");
    for (const [id, cfg] of Object.entries(PAIR_CONFIGS)) {
      expect(cfg.feedSymbol.length, id).toBeGreaterThan(0);
    }
    expect(priceDecimals(PAIR_CONFIGS["EUR/USD OTC"].spread)).toBe(5);
    expect(priceDecimals(PAIR_CONFIGS["Gold OTC"].spread)).toBe(2);
  });
});
