// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TelegramVerdictPanel } from "@/components/dashboard/TelegramVerdictPanel";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

function stubTerminal(over: Partial<TradingTerminal> = {}): TradingTerminal {
  return {
    pair: "Gold OTC",
    timeframe: { id: "30s", label: "30S", seconds: 30 } as TradingTerminal["timeframe"],
    botResults: {} as TradingTerminal["botResults"],
    telegramSignal: null,
    ...over,
  } as unknown as TradingTerminal;
}

describe("TelegramVerdictPanel", () => {
  afterEach(cleanup);

  it("renders the panel with a HOLD read when no data is present", () => {
    render(<TelegramVerdictPanel t={stubTerminal()} />);

    expect(screen.getByTestId("telegram-verdict-panel")).toBeInTheDocument();
    expect(screen.getByText("Telegram Verdict")).toBeInTheDocument();
    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
  });

  it("shows the telegram bot's direction, strength and gate chip", () => {
    render(
      <TelegramVerdictPanel
        t={stubTerminal({
          botResults: {
            TELEGRAM_NLP: {
              botId: "TELEGRAM_NLP",
              direction: "BUY",
              confidence: 93,
              winRate: 80,
              totalTrades: 20,
              wins: 16,
              losses: 4,
              gateOn: true,
              gateCleared: true,
              winRateCleared: true,
              source: "t.me/infinityai5m",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("BUY", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("93%")).toBeInTheDocument();
    expect(screen.getByText("t.me/infinityai5m")).toBeInTheDocument();
    expect(screen.getByText("GATE ✓")).toBeInTheDocument();
  });

  it("falls back to the telegram signal for direction and confidence", () => {
    render(
      <TelegramVerdictPanel
        t={stubTerminal({
          telegramSignal: {
            direction: "SELL",
            asset: "EUR/USD OTC",
            timeframe: "5M",
            expirySeconds: 300,
            confidence: 77,
            parsedAt: Date.now(),
            sourceChannel: "telegram-channels",
          } as unknown as TradingTerminal["telegramSignal"],
        })}
      />,
    );

    expect(screen.getByText("SELL", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("77%")).toBeInTheDocument();
    const panel = screen.getByTestId("telegram-verdict-panel");
    expect(panel).toHaveTextContent(/EUR\/USD OTC/);
    expect(panel).toHaveTextContent(/5M/);
  });

  it("shows the hold reason when the read is a HOLD", () => {
    render(
      <TelegramVerdictPanel
        t={stubTerminal({
          botResults: {
            TELEGRAM_NLP: {
              botId: "TELEGRAM_NLP",
              direction: "HOLD",
              confidence: 0,
              winRate: 30,
              totalTrades: 1,
              wins: 0,
              losses: 1,
              holdReason: "stale signal",
              gateOn: false,
              gateCleared: false,
              winRateCleared: false,
              source: "telegram-channels",
              at: Date.now(),
            },
          } as unknown as TradingTerminal["botResults"],
        })}
      />,
    );

    expect(screen.getByText("HOLD", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("stale signal")).toBeInTheDocument();
  });
});