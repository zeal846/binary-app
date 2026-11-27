// @vitest-environment jsdom
/**
 * Balance-bridge status bar (DOM level).
 *
 * The bar is a pure readout of the terminal's ledger state — no Convex
 * client involved, so it renders straight from a stubbed terminal. It must
 * surface the ACTIVE account's sync freshness (synced / near-stale / stale /
 * never matched) with a live stale countdown, the whole-bridge health chips,
 * and one-click sync / cabinet actions.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BalanceBridgeStatusBar } from "@/components/dashboard/BalanceBridgeStatusBar";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { STALE_SYNC_MS } from "@/hooks/use-stale-balance-alert";

const STALE_MS = STALE_SYNC_MS;
const NOW = 1_000_000;

function stubTerminal(
  over: Partial<TradingTerminal> = {},
): TradingTerminal {
  return {
    broker: "pocketoption",
    accountType: "live",
    now: NOW,
    accounts: [
      {
        _id: "a-live",
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        accountType: "live",
        balance: 1234.56,
        syncedAt: NOW - 60_000,
        syncedFrom: "web",
      },
      {
        _id: "a-demo",
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        accountType: "demo",
        balance: 50_000,
        syncedAt: NOW - 30_000,
        syncedFrom: "manual",
      },
    ],
    ...over,
  } as unknown as TradingTerminal;
}

describe("BalanceBridgeStatusBar", () => {
  afterEach(cleanup);

  it("shows the active account synced with a live stale countdown", () => {
    render(<BalanceBridgeStatusBar t={stubTerminal()} />);
    expect(screen.getByTestId("balance-bridge-status-bar")).toBeInTheDocument();
    expect(screen.getByText("SYNCED")).toBeInTheDocument();
    expect(screen.getByText("POCKET OPTION live")).toBeInTheDocument();
    expect(screen.getByText("$1,234.56")).toBeInTheDocument();
    expect(screen.getByText(/matched via terminal/)).toBeInTheDocument();
    // The app treats a sync as permanent (365-day window), so a 1-minute-old
    // sync shows the permanent readout rather than a near-term countdown.
    expect(screen.getByTestId("bridge-stale-countdown").textContent).toBe(
      "permanent — always fresh",
    );
  });

  it("flags a ledger nearing the stale edge", () => {
    render(
      <BalanceBridgeStatusBar
        t={stubTerminal({ now: NOW, accounts: [
          {
            _id: "a-live",
            broker: "pocketoption",
            brokerLabel: "POCKET OPTION",
            accountType: "live",
            balance: 100,
            syncedAt: NOW - (STALE_MS - 60_000),
            syncedFrom: "web",
          },
        ] as unknown as TradingTerminal["accounts"] })}
      />,
    );
    expect(screen.getByText("NEAR-STALE")).toBeInTheDocument();
  });

  it("flags a ledger past the no-match window as stale", () => {
    render(
      <BalanceBridgeStatusBar
        t={stubTerminal({ now: NOW, accounts: [
          {
            _id: "a-live",
            broker: "pocketoption",
            brokerLabel: "POCKET OPTION",
            accountType: "live",
            balance: 100,
            syncedAt: NOW - (STALE_MS + 1000),
            syncedFrom: "web",
          },
        ] as unknown as TradingTerminal["accounts"] })}
      />,
    );
    expect(screen.getByText("STALE")).toBeInTheDocument();
    expect(screen.getByText("stale — re-anchor now")).toBeInTheDocument();
  });

  it("flags a ledger that was never matched to a broker balance", () => {
    render(
      <BalanceBridgeStatusBar
        t={stubTerminal({ now: NOW, accounts: [
          {
            _id: "a-live",
            broker: "pocketoption",
            brokerLabel: "POCKET OPTION",
            accountType: "live",
            balance: 100,
            syncedAt: null,
            syncedFrom: null,
          },
        ] as unknown as TradingTerminal["accounts"] })}
      />,
    );
    expect(screen.getByText("NEVER MATCHED")).toBeInTheDocument();
    expect(
      screen.getByText(/never matched to POCKET OPTION yet/),
    ).toBeInTheDocument();
  });

  it("sums whole-bridge health into the chips", () => {
    render(
      <BalanceBridgeStatusBar
        t={stubTerminal({ now: NOW, accounts: [
          { _id: "1", accountType: "live", broker: "pocketoption", brokerLabel: "POCKET OPTION", syncedAt: NOW - 10_000 },
          { _id: "2", accountType: "demo", broker: "pocketoption", brokerLabel: "POCKET OPTION", syncedAt: NOW - (STALE_MS - 60_000) },
          { _id: "3", accountType: "live", broker: "quotex", brokerLabel: "QUOTEX", syncedAt: NOW - (STALE_MS + 1000) },
          { _id: "4", accountType: "demo", broker: "quotex", brokerLabel: "QUOTEX", syncedAt: null },
        ] as unknown as TradingTerminal["accounts"] })}
      />,
    );
    expect(screen.getByText("1 synced")).toBeInTheDocument();
    expect(screen.getByText("1 near-stale")).toBeInTheDocument();
    expect(screen.getByText("1 stale")).toBeInTheDocument();
    expect(screen.getByText("1 unmatched")).toBeInTheDocument();
  });

  it("Sync now opens the balance editor for the active account type", () => {
    const click = vi.fn();
    const el = { click } as unknown as HTMLElement;
    document.querySelector = vi.fn(
      (sel: string) => (sel === "[data-balance-sync=\"live\"]" ? el : null),
    ) as never;
    render(<BalanceBridgeStatusBar t={stubTerminal()} />);
    fireEvent.click(screen.getByTestId("bridge-sync-now"));
    expect(document.querySelector).toHaveBeenCalledWith(
      "[data-balance-sync=\"live\"]",
    );
    expect(click).toHaveBeenCalled();
  });

  it("opens the broker cabinet from the status bar", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<BalanceBridgeStatusBar t={stubTerminal()} />);
    fireEvent.click(
      screen.getByRole("button", { name: /Open POCKET OPTION cabinet/ }),
    );
    expect(open).toHaveBeenCalledWith(
      "https://pocketoption.com/en/cabinet",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });
});
