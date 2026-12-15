import { describe, expect, it } from "vitest";
import {
  GAINZ_SCREENER_TIMEFRAMES,
  sortGainzScreenerRows,
  buildGainzScreenerRow,
  gainzScreenerWindow,
} from "@/lib/gainzalgo-screener";
import type { GainzSignal } from "@/lib/gainzalgo-indicators";
import type { GainzSymbol } from "@/lib/gainzalgo";

const sym: GainzSymbol = {
  symbol: "XAU/USD",
  pair: "Gold OTC",
  label: "Gold",
  decimals: 2,
  assetClass: "forex",
};

describe("GainzAlgo screener helpers", () => {
  it("exposes 18 screener timeframes", () => {
    expect(GAINZ_SCREENER_TIMEFRAMES).toHaveLength(18);
  });

  it("sorts newest first by signal time", () => {
    const mk = (time: number) =>
      buildGainzScreenerRow({
        symbol: sym,
        timeframe: "1m",
        tierId: "t",
        tierName: "T",
        signal: {
          index: 1,
          time,
          direction: "buy",
          price: 100,
          labelPrice: 99,
          rsi: 40,
          atr: 1,
          takeProfit: null,
          stopLoss: null,
        } as GainzSignal,
        lastClose: 101,
      });
    const rows = sortGainzScreenerRows([mk(10), mk(20)], "newest");
    expect(rows.map((r) => r.time)).toEqual([20, 10]);
  });

  it("resolves freshness windows", () => {
    expect(gainzScreenerWindow("1h").seconds).toBe(3600);
    expect(gainzScreenerWindow("nope").id).toBe("24h");
  });
});
