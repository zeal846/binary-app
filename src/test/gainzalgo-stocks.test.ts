import { describe, expect, it } from "vitest";
import { GAINZ_SYMBOLS, gainzSymbol, gainzSymbolForPair } from "@/lib/gainzalgo";
import { gainzScreenerAssetClass } from "@/lib/gainzalgo-screener";

describe("GainzAlgo stock symbols", () => {
  it("includes ten stock symbols", () => {
    const stocks = GAINZ_SYMBOLS.filter((s) => s.assetClass === "stock");
    expect(stocks).toHaveLength(10);
    expect(stocks.map((s) => s.symbol)).toEqual([
      "NVDA",
      "AAPL",
      "MSFT",
      "AMZN",
      "META",
      "TSLA",
      "AMD",
      "GOOGL",
      "JPM",
      "NFLX",
    ]);
  });

  it("classifies stock symbols as stock for the screener", () => {
    for (const s of GAINZ_SYMBOLS.filter((x) => x.assetClass === "stock")) {
      expect(gainzScreenerAssetClass(s)).toBe("stock");
    }
  });

  it("resolves stock symbols via gainzSymbol", () => {
    expect(gainzSymbol("NVDA")?.assetClass).toBe("stock");
    expect(gainzSymbolForPair("NVDA")).toBe("NVDA");
  });
});
