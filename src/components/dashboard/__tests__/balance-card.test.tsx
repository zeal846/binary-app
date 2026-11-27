// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BalanceCard } from "@/components/dashboard/AccountStrip";
import { useBalanceSyncShortcut } from "@/hooks/use-balance-sync-shortcut";

describe("BalanceCard", () => {
  afterEach(cleanup);

  it("labels the balance honestly as a ledger, not a broker sync", () => {
    render(
      <BalanceCard
        label="Live"
        value={1000}
        active={false}
        tone="down"
        brokerLabel="POCKET OPTION"
      />,
    );
    expect(
      screen.getByText("ledger balance · set to match broker"),
    ).toBeInTheDocument();
    expect(screen.queryByText("synced to broker")).not.toBeInTheDocument();
    // No sync chip until a broker is connected.
    expect(screen.queryByText(/sync from broker/i)).not.toBeInTheDocument();
  });

  it("pre-fills the sync editor with the last known balance", () => {
    render(
      <BalanceCard
        label="Demo"
        value={1245.5}
        active
        tone="up"
        onSync={vi.fn()}
        brokerLabel="POCKET OPTION"
      />,
    );
    fireEvent.click(screen.getByTitle("Match POCKET OPTION cabinet balance"));
    expect(screen.getByPlaceholderText("Broker balance")).toHaveValue(1245.5);
  });

  it("sync-from-broker chip opens the cabinet and opens the pre-filled editor", () => {
    const onOpenCabinet = vi.fn();
    render(
      <BalanceCard
        label="Live"
        value={2500}
        active={false}
        tone="down"
        onSync={vi.fn()}
        brokerLabel="POCKET OPTION"
        connected
        onOpenCabinet={onOpenCabinet}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /sync from broker/i }));
    expect(onOpenCabinet).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText("Broker balance")).toHaveValue(2500);
  });

  it("dims the sync chip until the broker is connected", () => {
    const onOpenCabinet = vi.fn();
    render(
      <BalanceCard
        label="Demo"
        value={50000}
        active
        tone="up"
        onSync={vi.fn()}
        brokerLabel="POCKET OPTION"
        connected={false}
        onOpenCabinet={onOpenCabinet}
      />,
    );
    const chip = screen.getByRole("button", { name: /sync from broker/i });
    expect(chip).toBeDisabled();
    expect(chip).toHaveAttribute(
      "title",
      "Connect POCKET OPTION first to sync your balance",
    );
    fireEvent.click(chip);
    expect(onOpenCabinet).not.toHaveBeenCalled();
    expect(
      screen.queryByPlaceholderText("Broker balance"),
    ).not.toBeInTheDocument();
  });

  it("the S shortcut opens the pre-filled sync editor for the active account", () => {
    function Harness() {
      useBalanceSyncShortcut("demo");
      return (
        <BalanceCard
          label="Demo"
          value={999}
          active
          tone="up"
          onSync={vi.fn()}
          brokerLabel="POCKET OPTION"
        />
      );
    }
    render(<Harness />);
    fireEvent.keyDown(window, { key: "s" });
    expect(screen.getByPlaceholderText("Broker balance")).toHaveValue(999);
  });

  it("submits the broker-matched balance from the inline sync editor", () => {
    const onSync = vi.fn();
    render(
      <BalanceCard
        label="Demo"
        value={50000}
        active
        tone="up"
        onSync={onSync}
        brokerLabel="POCKET OPTION"
      />,
    );
    fireEvent.click(screen.getByTitle("Match POCKET OPTION cabinet balance"));
    fireEvent.change(screen.getByPlaceholderText("Broker balance"), {
      target: { value: "1245.50" },
    });
    fireEvent.click(screen.getByTitle("Save balance"));
    expect(onSync).toHaveBeenCalledWith(1245.5);
  });

  it("ignores an invalid draft balance", () => {
    const onSync = vi.fn();
    render(
      <BalanceCard
        label="Demo"
        value={50000}
        active
        tone="up"
        onSync={onSync}
      />,
    );
    fireEvent.click(screen.getByTitle(/cabinet balance/));
    fireEvent.change(screen.getByPlaceholderText("Broker balance"), {
      target: { value: "-5" },
    });
    fireEvent.click(screen.getByTitle("Save balance"));
    expect(onSync).not.toHaveBeenCalled();
  });

  it("marks the balance to the live price while a position is in the money", () => {
    render(
      <BalanceCard
        label="Demo"
        value={1000}
        active
        tone="up"
        mark={185}
        position={{
          direction: "BUY",
          entry: 2364.85,
          current: 2366.2,
          inTheMoney: true,
          floating: 185,
        }}
      />,
    );
    // Ledger 1000 + floating stake+payout 185.
    expect(screen.getByText("$1,185.00")).toBeInTheDocument();
    expect(screen.getByText("IN · +$185.00")).toBeInTheDocument();
    expect(
      screen.getByText(/2,364\.85 → 2,366\.20/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("open position · marked to live price"),
    ).toBeInTheDocument();
  });

  it("keeps the base balance and shows OUT when the position is losing", () => {
    render(
      <BalanceCard
        label="Live"
        value={2500}
        active={false}
        tone="down"
        mark={0}
        position={{
          direction: "SELL",
          entry: 2364.85,
          current: 2367.0,
          inTheMoney: false,
          floating: 0,
        }}
      />,
    );
    expect(screen.getByText("$2,500.00")).toBeInTheDocument();
    expect(screen.getByText("OUT")).toBeInTheDocument();
    expect(screen.queryByText("IN · ")).not.toBeInTheDocument();
  });

  it("shows live sync provenance after a bridge/manual match", () => {
    render(
      <BalanceCard
        label="Demo"
        value={1245.5}
        active
        tone="up"
        syncedAt={Date.now() - 4 * 60 * 1000}
        syncedFrom="mobile"
      />,
    );
    expect(screen.getByText(/matched via mobile app · 4m ago/)).toBeInTheDocument();
    // No settled trades yet → the card heartbeats as auto-track.
    expect(screen.getByText("auto-track")).toBeInTheDocument();
  });

  it("counts settled trades since the last match as a re-anchor nudge", () => {
    render(
      <BalanceCard
        label="Live"
        value={2500}
        active={false}
        tone="down"
        syncedAt={Date.now() - 60 * 1000}
        syncedFrom="web"
        settledSinceSync={3}
      />,
    );
    expect(screen.getByText("+3 since")).toBeInTheDocument();
    expect(screen.getByText(/matched via terminal · 1m ago/)).toBeInTheDocument();
  });

  it("pulses a re-anchor heartbeat when the ledger goes stale", () => {
    render(
      <BalanceCard
        label="Demo"
        value={1245.5}
        active
        tone="up"
        syncedAt={Date.now() - 11 * 60 * 1000}
        syncedFrom="manual"
        stale
      />,
    );
    expect(screen.getByText("re-anchor · S")).toBeInTheDocument();
    expect(screen.getByText(/matched via manual match · 11m ago/)).toBeInTheDocument();
  });

  it("flags a never-matched ledger with the manual-match hint", () => {
    render(
      <BalanceCard
        label="Live"
        value={2500}
        active={false}
        tone="down"
        brokerLabel="POCKET OPTION"
        syncedAt={null}
        syncedFrom={null}
      />,
    );
    expect(
      screen.getByText(/not matched to POCKET OPTION yet/),
    ).toBeInTheDocument();
  });
});
