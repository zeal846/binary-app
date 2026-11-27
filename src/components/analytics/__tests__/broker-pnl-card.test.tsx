// @vitest-environment jsdom
/**
 * Per-broker session P&L card — DOM level, ZERO mocks. Pure presentational:
 * real SessionStats rows in, rendered output out. The aggregation math lives
 * in sessionPnlByBroker, covered by the pure terminal-stats tests.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BrokerPnlCard } from "@/components/analytics/BrokerPnlCard";

describe("BrokerPnlCard", () => {
  afterEach(cleanup);

  it("renders each broker's net, count and win rate plus the total", () => {
    render(
      <BrokerPnlCard
        rows={[
          { broker: "quotex", label: "QUOTEX", count: 1, wins: 1, losses: 0, net: 12.4, winRate: 100 },
          { broker: "pocketoption", label: "POCKET OPTION", count: 2, wins: 1, losses: 1, net: -5, winRate: 50 },
        ]}
      />,
    );
    expect(screen.getByText("QUOTEX")).toBeInTheDocument();
    expect(screen.getByText("POCKET OPTION")).toBeInTheDocument();
    expect(screen.getByText("1 trade · 100%")).toBeInTheDocument();
    expect(screen.getByText("2 trades · 50%")).toBeInTheDocument();
    // Per-broker nets (formatUsd sign glyphs: + and − U+2212).
    expect(screen.getByText("+$12.40")).toBeInTheDocument();
    expect(screen.getByText("−$5.00")).toBeInTheDocument();
    // Header total across brokers.
    expect(screen.getByText("+$7.40")).toBeInTheDocument();
  });

  it("shows the empty state before any settled trade", () => {
    render(<BrokerPnlCard rows={[]} />);
    expect(
      screen.getByText(/No settled trades this session/),
    ).toBeInTheDocument();
  });
});
