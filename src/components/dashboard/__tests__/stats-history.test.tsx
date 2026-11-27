// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HistoryTable,
  StatsRow,
} from "@/components/dashboard/StatsHistory";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

// HistoryTable + StatsRow read `t.trades` (+ `t.signalLog` for the dissent
// hold count) — stub the rest of the terminal shape.
function stubTerminal(trades: unknown[], signalLog: unknown[] = []): TradingTerminal {
  return { trades, signalLog } as unknown as TradingTerminal;
}

const base = {
  _id: "t-1",
  status: "win",
  result: 8.5,
  openedAt: Date.now(),
  expirySeconds: 30,
  broker: "pocketoption",
  accountType: "demo" as const,
  pair: "Gold OTC",
  direction: "BUY" as const,
  amount: 10,
  payoutPct: 85,
  confidence: 92,
};

describe("HistoryTable mode column", () => {
  afterEach(cleanup);

  it("renders a Mode column with truthful MANUAL/AUTO badges", () => {
    render(
      <HistoryTable
        t={stubTerminal([
          { ...base, _id: "t-1", mode: "manual" },
          { ...base, _id: "t-2", status: "loss", result: -10, mode: "auto" },
        ])}
      />,
    );

    // Column header present.
    expect(screen.getByText("Mode")).toBeInTheDocument();

    // Both badges render with their mechanism hint.
    expect(screen.getByText("MANUAL")).toBeInTheDocument();
    expect(screen.getByText("AUTO")).toBeInTheDocument();
    expect(
      screen.getByTitle("Executed via a physical click"),
    ).toBeInTheDocument();
    expect(
      screen.getByTitle("Executed via a non-physical call"),
    ).toBeInTheDocument();
  });

  it("treats legacy trades without a mode as AUTO", () => {
    render(
      <HistoryTable
        t={stubTerminal([
          { ...base, _id: "t-1" },
          { ...base, _id: "t-2", status: "loss", result: -10, mode: "manual" },
        ])}
      />,
    );
    expect(screen.getAllByText("AUTO")).toHaveLength(1);
    expect(screen.getAllByText("MANUAL")).toHaveLength(1);
  });

  it("filters rows by execution mode", () => {
    render(
      <HistoryTable
        t={stubTerminal([
          { ...base, _id: "t-1", mode: "manual" },
          { ...base, _id: "t-2", status: "loss", result: -10, mode: "auto" },
          { ...base, _id: "t-3", status: "loss", result: -10, mode: "auto" },
        ])}
      />,
    );

    // All rows visible by default.
    expect(screen.getAllByText("AUTO")).toHaveLength(2);
    expect(screen.getAllByText("MANUAL")).toHaveLength(1);

    // Manual only.
    fireEvent.click(screen.getByRole("button", { name: "Filter: manual" }));
    expect(screen.queryAllByText("AUTO")).toHaveLength(0);
    expect(screen.getAllByText("MANUAL")).toHaveLength(1);

    // Auto only.
    fireEvent.click(screen.getByRole("button", { name: "Filter: auto" }));
    expect(screen.queryAllByText("MANUAL")).toHaveLength(0);
    expect(screen.getAllByText("AUTO")).toHaveLength(2);

    // Back to all.
    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    expect(screen.getAllByText("AUTO")).toHaveLength(2);
    expect(screen.getAllByText("MANUAL")).toHaveLength(1);
  });

  it("is controllable via props so the filter persists per user", () => {
    const onModeFilterChange = vi.fn();
    render(
      <HistoryTable
        t={stubTerminal([
          { ...base, _id: "t-1", mode: "manual" },
          { ...base, _id: "t-2", status: "loss", result: -10, mode: "auto" },
        ])}
        modeFilter="manual"
        onModeFilterChange={onModeFilterChange}
      />,
    );

    // The controlled filter already narrows the rows.
    expect(screen.getAllByText("MANUAL")).toHaveLength(1);
    expect(screen.queryByText("AUTO")).not.toBeInTheDocument();

    // Clicking a chip reports the new filter upward instead of mutating locally.
    fireEvent.click(screen.getByRole("button", { name: "Filter: auto" }));
    expect(onModeFilterChange).toHaveBeenCalledWith("auto");
  });

  it("labels a refunded trade as VOID instead of showing it as a $0 result", () => {
    render(
      <HistoryTable
        t={stubTerminal([
          { ...base, _id: "t-1", status: "void", result: 0, voidReason: "no server strike" },
        ])}
      />,
    );

    expect(screen.getByText("· VOID ·")).toBeInTheDocument();
    expect(
      screen.getByTitle(/stake was refunded in full/),
    ).toBeInTheDocument();
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
  });

  it("shows a mode-specific empty state when the filter excludes every row", () => {
    render(
      <HistoryTable
        t={stubTerminal([{ ...base, _id: "t-1", mode: "manual" }])}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Filter: auto" }));
    expect(screen.getByText("No trades in this mode yet.")).toBeInTheDocument();
  });
});

describe("StatsRow risk stats", () => {
  afterEach(cleanup);

  it("renders max drawdown and the longest losing streak", () => {
    render(
      <StatsRow
        t={stubTerminal([
          { ...base, _id: "t-1", status: "win", result: 10 },
          { ...base, _id: "t-2", status: "win", result: 10 },
          { ...base, _id: "t-3", status: "loss", result: -5 },
          { ...base, _id: "t-4", status: "loss", result: -5 },
        ])}
      />,
    );

    // Equity: 10 → 20 → 15 → 10 → max drawdown is −10.
    expect(screen.getByText("Max drawdown")).toBeInTheDocument();
    expect(screen.getByText("−$10.00")).toBeInTheDocument();

    // Two consecutive losses → longest losing streak of 2.
    expect(screen.getByText("Longest loss streak")).toBeInTheDocument();
    expect(screen.getByText("2L")).toBeInTheDocument();
  });

  it("is zero-safe with no settled trades", () => {
    render(<StatsRow t={stubTerminal([])} />);
    // Net P/L and Max drawdown both read $0.00 on an empty history.
    expect(screen.getAllByText("$0.00")).toHaveLength(2);
    expect(screen.getByText("0L")).toBeInTheDocument();
  });

  it("counts dissent-hold events from the live signal log", () => {
    const signalLog = [
      { at: 1, source: "heuristic", direction: "BUY", consensus: 92, threshold: 90, passed: true, dissent: 55, dissentHeld: true, agents: [] },
      { at: 2, source: "heuristic", direction: "SELL", consensus: 95, threshold: 90, passed: true, dissent: 8, agents: [] },
      { at: 3, source: "heuristic", direction: "BUY", consensus: 93, threshold: 90, passed: true, dissent: 60, dissentHeld: true, agents: [] },
    ];
    render(<StatsRow t={stubTerminal([], signalLog)} />);
    expect(screen.getByText("Dissent holds")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });
});
