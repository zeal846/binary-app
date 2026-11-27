// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TickerTape } from "@/components/dashboard/TickerTape";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

/** Minimal terminal shape that renders the ticker without crashing. */
function stubTerminal(over: Partial<TradingTerminal> = {}): TradingTerminal {
  return {
    now: Date.now(),
    candles: [],
    volatilityRatio: 1,
    ...over,
  } as unknown as TradingTerminal;
}

describe("TickerTape volatility regime", () => {
  afterEach(cleanup);

  it("shows the live volatility regime alongside the price tape", () => {
    render(<TickerTape t={stubTerminal({ volatilityRatio: 1.6 })} />);

    const chip = screen.getByTestId("ticker-volatility");
    expect(chip.textContent).toContain("Choppy");
    expect(chip.textContent).toContain("1.60×");
  });

  it("flags calm regimes and defaults to normal when unset", () => {
    const { rerender } = render(
      <TickerTape t={stubTerminal({ volatilityRatio: 0.6 })} />,
    );
    expect(screen.getByTestId("ticker-volatility").textContent).toContain("Calm");

    rerender(<TickerTape t={stubTerminal({})} />);
    expect(screen.getByTestId("ticker-volatility").textContent).toContain("Normal");
    expect(screen.getByTestId("ticker-volatility").textContent).toContain("1.00×");
  });
});
