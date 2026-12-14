// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AiAgentConsensusPanel } from "@/components/dashboard/AiAgentConsensusPanel";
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

describe("AiAgentConsensusPanel", () => {
  afterEach(cleanup);

  it("renders the panel with a HOLD read when no data is present", () => {
    render(<AiAgentConsensusPanel t={stubTerminal()} />);

    expect(screen.getByTestId("ai-agent-consensus-panel")).toBeInTheDocument();
    expect(screen.getByText("AI-Agent Consensus")).toBeInTheDocument();
    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getAllByText("0%").length).toBeGreaterThan(0);
  });

  it("shows the agent bot's direction, strength and gate chip", () => {
    render(
      <AiAgentConsensusPanel
        t={stubTerminal({
          botResults: {
            AI_AGENT: {
              botId: "AI_AGENT",
              direction: "SELL",
              confidence: 64,
              winRate: 58,
              totalTrades: 9,
              wins: 5,
              losses: 4,
              gateOn: true,
              gateCleared: false,
              winRateCleared: true,
              source: "agent-consensus",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("SELL", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("64%")).toBeInTheDocument();
    expect(screen.getByText("✗")).toBeInTheDocument();
  });

  it("falls back to the signal board for direction and consensus", () => {
    render(
      <AiAgentConsensusPanel
        t={stubTerminal({
          signal: {
            direction: "BUY",
            consensus: 91,
            dissent: 12,
            agents: [
              { name: "CLAUDE", vote: "BUY", confidence: 90 },
              { name: "DEEPSEEK", vote: "BUY", confidence: 85 },
            ],
          } as unknown as TradingTerminal["signal"],
        })}
      />,
    );

    expect(screen.getByText("BUY", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("91%")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument(); // agents
    expect(screen.getByText("12%")).toBeInTheDocument(); // dissent
  });

  it("shows the hold reason when the read is a HOLD", () => {
    render(
      <AiAgentConsensusPanel
        t={stubTerminal({
          botResults: {
            AI_AGENT: {
              botId: "AI_AGENT",
              direction: "HOLD",
              confidence: 0,
              winRate: 40,
              totalTrades: 3,
              wins: 1,
              losses: 2,
              holdReason: "dissent too high",
              gateOn: true,
              gateCleared: false,
              winRateCleared: false,
              source: "agent-consensus",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("dissent too high")).toBeInTheDocument();
  });
});