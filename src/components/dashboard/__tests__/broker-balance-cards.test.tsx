// @vitest-environment jsdom
/**
 * Per-broker balance sync cards (DOM level).
 *
 * Covers every behavior of the panel: one card per *other* connected broker
 * (the actively-traded one stays in the main strip), live demo/live balances
 * from the same reactive ledger, matched/stale freshness, the inline sync
 * editor, the one-click "Cabinet" match flow, the "Use in terminal" broker
 * switch, and the connected-but-not-tracked CTA.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrokerBalanceCards } from "@/components/dashboard/BrokerBalanceCards";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

// vi.mock factories are hoisted above the imports, so all state they touch
// must live in vi.hoisted containers (same pattern as terminal.test.tsx).
const catalogState = vi.hoisted(() => {
  // Stable, distinct references for the catalog + trade-routes queries so the
  // convex/react mock can tell them apart from anything else.
  const catalog = {
    brokers: { catalog: {} },
    trading: { tradeRoutes: { list: {} } },
  };
  // The current payloads — each test sets these before rendering.
  const current = { fn: () => [] as unknown[] };
  const routes = { fn: () => [] as unknown[] };
  return { catalog, current, routes };
});

vi.mock("@/convex/_generated/api", () => ({
  api: catalogState.catalog,
  internal: {},
  components: {},
}));

// The panel queries the broker catalog + the routed-ticket ledger.
vi.mock("convex/react", () => ({
  useQuery: (fn: unknown) => {
    if (fn === catalogState.catalog.brokers.catalog) return catalogState.current.fn();
    if (fn === catalogState.catalog.trading.tradeRoutes.list) {
      return catalogState.routes.fn();
    }
    return undefined;
  },
}));

// Minimal terminal object — only the fields BrokerBalanceCards touches.
function makeTerminal(overrides: Partial<TradingTerminal> = {}) {
  return {
    broker: "pocketoption" as TradingTerminal["broker"],
    now: Date.now(),
    accounts: [],
    trades: [],
    selectBroker: vi.fn(),
    setAccountBalance: vi.fn(),
    ...overrides,
  } as unknown as TradingTerminal & {
    selectBroker: ReturnType<typeof vi.fn>;
    setAccountBalance: ReturnType<typeof vi.fn>;
  };
}

function connected(broker: string, extra: Record<string, unknown> = {}) {
  return {
    id: broker,
    label: broker.toUpperCase().replace("_", " "),
    domain: `${broker}.com`,
    portalUrl: `https://${broker}.com/login`,
    status: "connected",
    ...extra,
  };
}

const QUOTEX = connected("quotex", {
  label: "QUOTEX",
  domain: "qxbroker.io",
  portalUrl: "https://qxbroker.io/en/sign-in",
});
const DERIV = connected("deriv", {
  label: "DERIV",
  domain: "deriv.com",
  portalUrl: "https://app.deriv.com/",
});

describe("BrokerBalanceCards", () => {
  afterEach(cleanup);

  it("renders nothing when the active broker is the only connection", () => {
    catalogState.current.fn = () => [connected("pocketoption")];
    const t = makeTerminal();
    const { container } = render(<BrokerBalanceCards t={t} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("broker-balance-cards")).not.toBeInTheDocument();
  });

  it("renders a card per other connected broker with live balances", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX, DERIV];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
          syncedAt: Date.now() - 2 * 60 * 1000,
          syncedFrom: "web",
        },
        {
          _id: "q-live",
          broker: "quotex",
          accountType: "live",
          balance: 1000,
          syncedAt: Date.now() - 2 * 60 * 1000,
          syncedFrom: "web",
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);

    // Both connected non-active brokers get a card.
    const panel = screen.getByTestId("broker-balance-cards");
    expect(within(panel).getByText("QUOTEX")).toBeInTheDocument();
    expect(within(panel).getByText("DERIV")).toBeInTheDocument();
    // Header counts the covered brokers.
    expect(within(panel).getByText("2 other connected brokers")).toBeInTheDocument();
    // Balances render formatted.
    expect(screen.getByText("$50,000.00")).toBeInTheDocument();
    expect(screen.getByText("$1,000.00")).toBeInTheDocument();
    // Freshness from the ledger's last match.
    expect(screen.getAllByText(/matched · 2m ago/).length).toBeGreaterThan(0);
  });

  it("flags never-matched accounts and offers the tracking CTA", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
          syncedAt: null,
          syncedFrom: null,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    // The never-matched Demo ledger (and the absent Live ledger) both carry
    // the honest "not matched yet" hint.
    expect(
      screen.getAllByText(/not matched to QUOTEX yet/).length,
    ).toBeGreaterThan(0);

    // DERIV is connected but has no ledger rows yet → select-to-track CTA.
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX, DERIV];
    const t2 = makeTerminal();
    render(<BrokerBalanceCards t={t2} />);
    fireEvent.click(
      screen.getByRole("button", { name: /Select DERIV to start tracking/ }),
    );
    expect(t2.selectBroker).toHaveBeenCalledWith("deriv");
  });

  it("pulses stale when a match is past the permanent sync window", () => {
    const now = Date.now();
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      now,
      accounts: [
        {
          _id: "q-live",
          broker: "quotex",
          accountType: "live",
          balance: 1000,
          // The app treats a sync as permanent (365-day window) — go past it
          // to exercise the stale pulse.
          syncedAt: now - (365 * 24 * 60 * 60 * 1000 + 60_000),
          syncedFrom: "manual",
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    expect(screen.getByText(/matched ·/)).toBeInTheDocument();
    expect(screen.getByText(/stale/)).toBeInTheDocument();
  });

  it("Use in terminal switches the terminal to that broker", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    fireEvent.click(screen.getByRole("button", { name: /Use in terminal/i }));
    expect(t.selectBroker).toHaveBeenCalledWith("quotex");
  });

  it("saves a broker-matched balance from the inline sync editor", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    fireEvent.click(screen.getByTitle("Match QUOTEX demo balance"));
    fireEvent.change(screen.getByPlaceholderText("Broker balance"), {
      target: { value: "1245.50" },
    });
    fireEvent.click(screen.getByTitle("Save balance"));
    expect(t.setAccountBalance).toHaveBeenCalledWith("q-demo", 1245.5);
  });

  it("rejects an invalid draft balance", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    fireEvent.click(screen.getByTitle("Match QUOTEX demo balance"));
    fireEvent.change(screen.getByPlaceholderText("Broker balance"), {
      target: { value: "-5" },
    });
    fireEvent.click(screen.getByTitle("Save balance"));
    expect(t.setAccountBalance).not.toHaveBeenCalled();
  });

  it("shows settled P&L history per broker", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
      trades: [
        { _id: "t1", broker: "quotex", status: "settled", result: 12.4 },
        { _id: "t2", broker: "quotex", status: "settled", result: -5 },
        // Open trades don't count toward settled P&L yet.
        { _id: "t3", broker: "quotex", status: "open", result: 0 },
        // Other brokers' trades never leak into this card.
        { _id: "t4", broker: "deriv", status: "settled", result: 99 },
      ] as unknown as TradingTerminal["trades"],
    });
    render(<BrokerBalanceCards t={t} />);
    // Net 12.40 − 5.00 = +7.40 across the two settled trades.
    expect(screen.getByText("+$7.40")).toBeInTheDocument();
    expect(screen.getByText(/P&L · 2 settled/)).toBeInTheDocument();
  });

  it("shows the per-broker reminder chip with the global default delay", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    catalogState.routes.fn = () => [];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);

    const chip = screen.getByTestId("broker-reminder-chip");
    // No override → the 30-minute global default, no tickets awaiting.
    expect(chip.textContent).toContain("reminder");
    expect(chip.textContent).toContain("30m");
    expect(chip.textContent).not.toContain("awaiting");
    expect(chip.getAttribute("title")).toContain("after 30 min");
  });

  it("shows the broker's override delay and its awaiting-ticket count", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    catalogState.routes.fn = () => [
      {
        _id: "r1",
        broker: "quotex",
        routedAt: Date.now() - 5 * 60 * 1000,
        confirmedAt: null,
      },
      {
        _id: "r2",
        broker: "quotex",
        routedAt: Date.now() - 3 * 60 * 1000,
        confirmedAt: null,
      },
      // Confirmed + other-broker tickets never count as awaiting here.
      {
        _id: "r3",
        broker: "quotex",
        routedAt: Date.now() - 60 * 60 * 1000,
        confirmedAt: Date.now() - 59 * 60 * 1000,
      },
      {
        _id: "r4",
        broker: "deriv",
        routedAt: Date.now() - 5 * 60 * 1000,
        confirmedAt: null,
      },
    ];
    const t = makeTerminal({
      reminderDelayMinutes: 30,
      reminderDelayByBroker: { quotex: 5 },
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);

    const chip = screen.getByTestId("broker-reminder-chip");
    expect(chip.textContent).toContain("5m");
    expect(chip.textContent).toContain("2 awaiting");
  });

  it("shows a losing broker P&L in red", () => {
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-demo",
          broker: "quotex",
          accountType: "demo",
          balance: 50000,
        },
      ] as unknown as TradingTerminal["accounts"],
      trades: [
        { _id: "t1", broker: "quotex", status: "settled", result: -8 },
      ] as unknown as TradingTerminal["trades"],
    });
    render(<BrokerBalanceCards t={t} />);
    expect(screen.getByText("−$8.00")).toBeInTheDocument();
    expect(screen.getByText(/P&L · 1 settled/)).toBeInTheDocument();
  });

  it("Cabinet opens the portal and pre-fills the editor", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    catalogState.current.fn = () => [connected("pocketoption"), QUOTEX];
    const t = makeTerminal({
      accounts: [
        {
          _id: "q-live",
          broker: "quotex",
          accountType: "live",
          balance: 1000,
        },
      ] as unknown as TradingTerminal["accounts"],
    });
    render(<BrokerBalanceCards t={t} />);
    // Two rows render (Demo + Live); only the Live row has a ledger, so its
    // Cabinet button is the enabled one.
    const cabinet = screen
      .getAllByRole("button", { name: /Cabinet/i })
      .find((b) => !(b as HTMLButtonElement).disabled);
    expect(cabinet).toBeDefined();
    fireEvent.click(cabinet!);
    expect(open).toHaveBeenCalledWith(
      "https://qxbroker.io/en/sign-in",
      "_blank",
      "noopener,noreferrer",
    );
    // The editor opens pre-filled with the last known balance.
    expect(screen.getByPlaceholderText("Broker balance")).toHaveValue(1000);
    open.mockRestore();
  });
});
