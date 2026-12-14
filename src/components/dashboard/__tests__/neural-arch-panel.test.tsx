// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { NeuralArchPanel } from "@/components/dashboard/NeuralArchPanel";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

function stubTerminal(over: Partial<TradingTerminal> = {}): TradingTerminal {
  return {
    pair: "Gold OTC",
    timeframe: { id: "30s", label: "30S", seconds: 30 } as TradingTerminal["timeframe"],
    botResults: {} as TradingTerminal["botResults"],
    signal: null,
    ...over,
  } as unknown as TradingTerminal;
}

describe("NeuralArchPanel", () => {
  afterEach(cleanup);

  it("renders the panel with a HOLD read when no data is present", () => {
    render(<NeuralArchPanel t={stubTerminal()} />);

    expect(screen.getByTestId("neural-arch-panel")).toBeInTheDocument();
    expect(screen.getByText("Neural Arch Intelligence Consensus")).toBeInTheDocument();
    // Default direction is HOLD and strength 0.
    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
  });

  it("shows the neural-arch bot's direction, strength and gate chip", () => {
    render(
      <NeuralArchPanel
        t={stubTerminal({
          botResults: {
            NEURAL_NETWORK: {
              botId: "NEURAL_NETWORK",
              direction: "BUY",
              confidence: 88,
              winRate: 72,
              totalTrades: 14,
              wins: 10,
              losses: 4,
              gateOn: true,
              gateCleared: true,
              winRateCleared: true,
              source: "candle-analysis",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("BUY", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("88%")).toBeInTheDocument();
    expect(screen.getByText(/Win rate/)).toBeInTheDocument();
    expect(screen.getByText("72%")).toBeInTheDocument();
    expect(screen.getByText("14 trades")).toBeInTheDocument();
    expect(screen.getByText("GATE ✓")).toBeInTheDocument();
  });

  it("falls back to the neural agent vote from the signal board", () => {
    render(
      <NeuralArchPanel
        t={stubTerminal({
          signal: {
            direction: "SELL",
            consensus: 60,
            dissent: 10,
            agents: [
              { name: "NEURAL_NETWORK", vote: "SELL", confidence: 75 },
            ],
          } as unknown as TradingTerminal["signal"],
        })}
      />,
    );

    expect(screen.getByText("SELL", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("shows the hold reason when the read is a HOLD", () => {
    render(
      <NeuralArchPanel
        t={stubTerminal({
          botResults: {
            NEURAL_NETWORK: {
              botId: "NEURAL_NETWORK",
              direction: "HOLD",
              confidence: 0,
              winRate: 50,
              totalTrades: 2,
              wins: 1,
              losses: 1,
              holdReason: "no side from candles",
              gateOn: false,
              gateCleared: false,
              winRateCleared: true,
              source: "candle-analysis",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("no side from candles")).toBeInTheDocument();
  });

  it("omits the win-rate row when there is no bot result", () => {
    render(<NeuralArchPanel t={stubTerminal()} />);

    expect(screen.queryByText(/Win rate/)).not.toBeInTheDocument();
    expect(screen.queryByText(/trades/)).not.toBeInTheDocument();
  });
});