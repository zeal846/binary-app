import { describe, expect, it } from "vitest";
import {
  DEFAULT_GAINZ_SYMBOL,
  GAINZ_INTERVALS,
  GAINZ_SYMBOLS,
  gainzHistoryUrl,
  gainzInterval,
  gainzSymbol,
  gainzSymbolForPair,
  mergeGainzBars,
  parseGainzHistory,
  type GainzBar,
} from "@/lib/gainzalgo";
import {
  GAINZ_STRATEGIES,
  computeGainzAtr,
  computeGainzIndicators,
  computeGainzRsi,
  getGainzStrategy,
} from "@/lib/gainzalgo-indicators";

function candle(
  time: number,
  open: number,
  close: number,
  high: number,
  low: number,
  volume = 100,
): GainzBar {
  return { time, open, high, low, close, volume };
}

/** 20 declining bars followed by an engulfing BUY bar at index 20. */
function buySetup(): GainzBar[] {
  const bars: GainzBar[] = [];
  for (let i = 0; i < 20; i++) {
    const open = 100 - 0.5 * i;
    const close = open - 0.5;
    bars.push(candle(1_700_000_000 + i * 60, open, close, open + 0.1, close - 0.1));
  }
  bars.push(candle(1_700_000_000 + 20 * 60, 89.9, 90.7, 90.8, 89.8));
  return bars;
}

/** 20 rising bars followed by an engulfing SELL bar at index 20. */
function sellSetup(): GainzBar[] {
  const bars: GainzBar[] = [];
  for (let i = 0; i < 20; i++) {
    const open = 100 + 0.5 * i;
    const close = open + 0.5;
    bars.push(candle(1_700_000_000 + i * 60, open, close, close + 0.1, open - 0.1));
  }
  bars.push(candle(1_700_000_000 + 20 * 60, 110.1, 109.2, 110.2, 109.1));
  return bars;
}

/**
 * Buy, no-signal pullback, buy again — lets us verify the no-repeat rule:
 * Standard repeats the direction, Pro / V2 skip the repeated BUY.
 */
function repeatBuySetup(): GainzBar[] {
  const bars = buySetup();
  bars.push(candle(1_700_000_000 + 21 * 60, 90.7, 90.2, 90.75, 90.1));
  bars.push(candle(1_700_000_000 + 22 * 60, 90.1, 90.9, 91.0, 90.0));
  return bars;
}

describe("GainzAlgo timeframe and market config", () => {
  it("exposes the eight terminal timeframes in order with their resolutions", () => {
    expect(GAINZ_INTERVALS.map((i) => i.id)).toEqual([
      "1m",
      "2m",
      "3m",
      "5m",
      "10m",
      "15m",
      "30m",
      "1h",
    ]);
    expect(GAINZ_INTERVALS.map((i) => i.resolution)).toEqual([
      "1",
      "2",
      "3",
      "5",
      "10",
      "15",
      "30",
      "60",
    ]);
    expect(gainzInterval("1h").seconds).toBe(3600);
  });

  it("maps every terminal pair to a real GainzAlgo market symbol", () => {
    expect(gainzSymbolForPair("Gold OTC")).toBe("XAU/USD");
    expect(gainzSymbolForPair("EUR/USD OTC")).toBe("EUR/USD");
    expect(gainzSymbolForPair("Bitcoin OTC")).toBe("BTC/USD");
    expect(gainzSymbolForPair("Silver OTC")).toBe("XAG/USD");
    expect(gainzSymbolForPair("Unknown pair")).toBe(DEFAULT_GAINZ_SYMBOL);
    expect(gainzSymbolForPair()).toBe(DEFAULT_GAINZ_SYMBOL);
    for (const s of GAINZ_SYMBOLS) {
      expect(gainzSymbol(s.symbol)).toEqual(s);
      expect(gainzSymbolForPair(s.pair)).toBe(s.symbol);
    }
  });
});

describe("GainzAlgo UDF history parsing and merging", () => {
  it("parses a valid UDF payload into sorted bars", () => {
    const bars = parseGainzHistory({
      s: "ok",
      t: [1_700_000_120, 1_700_000_060],
      o: [2, 1],
      h: [2.5, 1.5],
      l: [1.5, 0.5],
      c: [2.2, 1.2],
      v: [20, 10],
    });
    expect(bars).toEqual([
      { time: 1_700_000_060, open: 1, high: 1.5, low: 0.5, close: 1.2, volume: 10 },
      { time: 1_700_000_120, open: 2, high: 2.5, low: 1.5, close: 2.2, volume: 20 },
    ]);
  });

  it("returns no bars for no_data and throws on malformed payloads", () => {
    expect(parseGainzHistory({ s: "no_data" })).toEqual([]);
    expect(() => parseGainzHistory(null)).toThrow();
    expect(() => parseGainzHistory({ s: "error", errmsg: "boom" })).toThrow("boom");
    expect(() => parseGainzHistory({ s: "ok" })).toThrow();
    expect(() =>
      parseGainzHistory({ s: "ok", t: [1], o: [1, 2], h: [1], l: [1], c: [1] }),
    ).toThrow();
    expect(() =>
      parseGainzHistory({ s: "ok", t: [1], o: ["x"], h: [1], l: [1], c: [1] }),
    ).toThrow();
  });

  it("merges live polls by replacing the forming bar and appending new bars", () => {
    const existing = [
      candle(60, 1, 2, 3, 0.5),
      candle(120, 2, 3, 4, 1.5, 10),
    ];
    const incoming = [
      candle(120, 2, 3.5, 4.2, 1.5, 25),
      candle(180, 3.5, 4, 4.5, 3, 5),
    ];
    const merged = mergeGainzBars(existing, incoming);
    expect(merged.map((b) => b.time)).toEqual([60, 120, 180]);
    expect(merged[1].close).toBe(3.5);
    expect(merged[1].volume).toBe(25);
    expect(mergeGainzBars(existing, [])).toBe(existing);
  });

  it("builds the same-origin proxy URL with symbol, resolution and countback", () => {
    const url = gainzHistoryUrl({
      symbol: "XAU/USD",
      resolution: "5",
      countback: 320,
      to: 1_700_000_000,
    });
    expect(url.startsWith("/api/gz/history?")).toBe(true);
    const parsed = new URL(url, "http://localhost");
    expect(parsed.searchParams.get("symbol")).toBe("XAU/USD");
    expect(parsed.searchParams.get("resolution")).toBe("5");
    expect(parsed.searchParams.get("countback")).toBe("320");
    expect(parsed.searchParams.get("to")).toBe("1700000000");
    expect(parsed.searchParams.has("live")).toBe(false);

    const live = new URL(
      gainzHistoryUrl({
        symbol: "EUR/USD",
        resolution: "1",
        countback: 3,
        live: true,
        to: 10,
      }),
      "http://localhost",
    );
    expect(live.searchParams.get("live")).toBe("1");
  });
});

describe("GainzAlgo indicator presets", () => {
  it("publishes the five built-in buy/sell indicator presets", () => {
    expect(GAINZ_STRATEGIES.map((s) => s.name)).toEqual([
      "GainzAlgo Standard",
      "GainzAlgo Pro",
      "GainzAlgo V2 Essential",
      "GainzAlgo V2 Proficient",
      "GainzAlgo V2 Alpha",
    ]);
    expect(getGainzStrategy("gainzalgo-standard")).toMatchObject({
      csi: 0.5,
      rsiThreshold: 50,
      candleDeltaLength: 5,
      noRepeat: false,
      tpSl: null,
    });
    expect(getGainzStrategy("gainzalgo-pro")).toMatchObject({
      csi: 0.5,
      rsiThreshold: 50,
      candleDeltaLength: 5,
      noRepeat: true,
      tpSl: null,
    });
    expect(getGainzStrategy("gainzalgo-v2-essential")).toMatchObject({
      csi: 0.5,
      rsiThreshold: 70,
      candleDeltaLength: 4,
      noRepeat: true,
      tpSl: { multiplier: 1, rrr: "1:2", precision: 2 },
    });
    expect(getGainzStrategy("gainzalgo-v2-proficient")).toMatchObject({
      csi: 0.7,
      rsiThreshold: 60,
      candleDeltaLength: 4,
      noRepeat: true,
      tpSl: { multiplier: 1, rrr: "1:2", precision: 2 },
    });
    expect(getGainzStrategy("gainzalgo-v2-alpha")).toMatchObject({
      csi: 0.7,
      rsiThreshold: 80,
      candleDeltaLength: 10,
      noRepeat: true,
      tpSl: { multiplier: 1, rrr: "1:2", precision: 2 },
    });
    expect(getGainzStrategy("off")).toBeNull();
    expect(getGainzStrategy("nope")).toBeNull();
  });

  it("computes Wilder RSI(14) and ATR(14)", () => {
    const rising = Array.from({ length: 20 }, (_, i) =>
      candle(1_700_000_000 + i * 60, 100 + i, 101 + i, 101.2 + i, 99.8 + i),
    );
    const falling = Array.from({ length: 20 }, (_, i) =>
      candle(1_700_000_000 + i * 60, 101 - i, 100 - i, 101.2 - i, 99.8 - i),
    );
    expect(computeGainzRsi(rising, 14)[rising.length - 1]).toBe(100);
    expect(computeGainzRsi(falling, 14)[falling.length - 1]).toBe(0);
    expect(computeGainzRsi(rising.slice(0, 10), 14)[9]).toBeNull();

    const flat = Array.from({ length: 20 }, (_, i) =>
      candle(1_700_000_000 + i * 60, 99, 100, 101, 99),
    );
    expect(computeGainzAtr(flat, 14)[flat.length - 1]).toBeCloseTo(2, 8);
    expect(computeGainzAtr(flat.slice(0, 10), 14)[9]).toBeNull();
  });

  it("detects a BUY signal with every preset on an engulfing reversal", () => {
    const bars = buySetup();
    for (const strategy of GAINZ_STRATEGIES) {
      const { signals } = computeGainzIndicators(bars, strategy);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        index: 20,
        time: bars[20].time,
        direction: "buy",
        price: 90.7,
        labelPrice: 89.8,
      });
    }
  });

  it("detects a SELL signal with every preset on an engulfing reversal", () => {
    const bars = sellSetup();
    for (const strategy of GAINZ_STRATEGIES) {
      const { signals } = computeGainzIndicators(bars, strategy);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        index: 20,
        direction: "sell",
        price: 109.2,
        labelPrice: 110.2,
      });
    }
  });

  it("adds ATR(14) take-profit and stop-loss levels only for V2 presets", () => {
    const buyBars = buySetup();
    const sellBars = sellSetup();

    for (const id of ["gainzalgo-standard", "gainzalgo-pro"]) {
      const strategy = getGainzStrategy(id)!;
      const [buy] = computeGainzIndicators(buyBars, strategy).signals;
      expect(buy.takeProfit).toBeNull();
      expect(buy.stopLoss).toBeNull();
      expect(buy.atr).toBeNull();
    }

    for (const id of [
      "gainzalgo-v2-essential",
      "gainzalgo-v2-proficient",
      "gainzalgo-v2-alpha",
    ]) {
      const strategy = getGainzStrategy(id)!;
      const [buy] = computeGainzIndicators(buyBars, strategy).signals;
      expect(buy.takeProfit).not.toBeNull();
      expect(buy.stopLoss).not.toBeNull();
      expect(buy.atr).not.toBeNull();
      // BUY: TP above entry, SL below entry, TP distance = 2 × SL distance.
      expect(buy.takeProfit!).toBeGreaterThan(buy.price);
      expect(buy.stopLoss!).toBeLessThan(buy.price);
      expect(
        Math.abs(
          (buy.takeProfit! - buy.price) - 2 * (buy.price - buy.stopLoss!),
        ),
      ).toBeLessThan(0.05);
      expect(buy.takeProfit!).toBeCloseTo(buy.price + 2 * buy.atr!, 1);
      expect(buy.stopLoss!).toBeCloseTo(buy.price - buy.atr!, 1);
      // Rounded up to 2 decimals.
      expect(Math.abs(buy.takeProfit! * 100 - Math.round(buy.takeProfit! * 100))).toBeLessThan(1e-6);
      expect(Math.abs(buy.stopLoss! * 100 - Math.round(buy.stopLoss! * 100))).toBeLessThan(1e-6);

      const [sell] = computeGainzIndicators(sellBars, strategy).signals;
      expect(sell.takeProfit!).toBeLessThan(sell.price);
      expect(sell.stopLoss!).toBeGreaterThan(sell.price);
      expect(
        Math.abs(
          (sell.price - sell.takeProfit!) - 2 * (sell.stopLoss! - sell.price),
        ),
      ).toBeLessThan(0.05);
      expect(sell.takeProfit!).toBeCloseTo(sell.price - 2 * sell.atr!, 1);
      expect(sell.stopLoss!).toBeCloseTo(sell.price + sell.atr!, 1);
    }
  });

  it("respects the no-repeat rule: Standard repeats BUY, Pro and V2 skip it", () => {
    const bars = repeatBuySetup();
    const standard = computeGainzIndicators(
      bars,
      getGainzStrategy("gainzalgo-standard")!,
    );
    expect(standard.signals.map((s) => s.index)).toEqual([20, 22]);
    expect(standard.signals.map((s) => s.direction)).toEqual(["buy", "buy"]);

    for (const id of [
      "gainzalgo-pro",
      "gainzalgo-v2-essential",
      "gainzalgo-v2-proficient",
      "gainzalgo-v2-alpha",
    ]) {
      const { signals } = computeGainzIndicators(bars, getGainzStrategy(id)!);
      expect(signals.map((s) => s.index)).toEqual([20]);
      expect(signals[0].direction).toBe("buy");
    }
  });

  it("returns no signals for an empty or flat series", () => {
    expect(computeGainzIndicators([], getGainzStrategy("gainzalgo-standard")!)).toEqual({
      signals: [],
      rsi: null,
      atr: null,
    });
    const flat = Array.from({ length: 20 }, (_, i) =>
      candle(1_700_000_000 + i * 60, 100, 100, 100.2, 99.8),
    );
    const strategy = getGainzStrategy("gainzalgo-v2-alpha")!;
    expect(computeGainzIndicators(flat, strategy).signals).toEqual([]);
    expect(computeGainzIndicators(flat, strategy).rsi).toBeNull();
  });
});
