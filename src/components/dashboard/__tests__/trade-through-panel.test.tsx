// @vitest-environment jsdom
/**
 * Live trade-through (DOM level).
 *
 * The panel turns the machine's next execution into an exact broker order
 * ticket, routes it to the selected broker's cabinet (persisted via the real
 * Convex mutation shape), and shows the recent routed tickets with one-click
 * confirmation. Only React/Convex INFRASTRUCTURE is mocked (the Convex
 * client + sonner) — all ticket math comes from the pure lib and the
 * persistence contract is proven against the real backend in
 * src/test/trade-routes.test.ts.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TradeThroughPanel } from "@/components/dashboard/TradeThroughPanel";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

const toastMock = vi.hoisted(() => ({ toast: vi.fn() }));

// Path-keyed api proxy (same pattern as terminal.test.tsx) so the convex
// mock can tell list/route/confirm apart.
const apiState = vi.hoisted(() => {
  const proxies = new Map<string, object>();
  const get = (path: string) => (_t: unknown, key: string) => {
    const child = path ? `${path}.${key}` : key;
    if (!proxies.has(child)) {
      proxies.set(child, new Proxy({}, { get: get(child) }));
    }
    return proxies.get(child)!;
  };
  const api = new Proxy({}, { get: get("") }) as {
    trading: {
      tradeRoutes: { list: object; route: object; confirm: object };
    };
  };
  return {
    api,
    list: api.trading.tradeRoutes.list,
    route: api.trading.tradeRoutes.route,
    confirm: api.trading.tradeRoutes.confirm,
  };
});

const routeCalls = vi.hoisted(() => [] as Record<string, unknown>[]);

// A tiny reactive store backing the list query — the same subscription shape
// the real Convex client provides, so the panel re-renders when a route is
// persisted or confirmed (the REAL useSyncExternalStore hook drives it).
const store = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  listeners: new Set<() => void>(),
  subscribe(cb: () => void) {
    store.listeners.add(cb);
    return () => {
      store.listeners.delete(cb);
    };
  },
  getSnapshot() {
    return store.rows;
  },
  emit() {
    store.listeners.forEach((l) => l());
  },
}));

vi.mock("@/convex/_generated/api", () => ({
  api: apiState.api,
  internal: {},
  components: {},
}));

vi.mock("convex/react", async () => {
  const React = await import("react");
  return {
    useQuery: (fn: unknown) => {
      // Always subscribe (unconditional hook call), then serve the list query.
      const rows = React.useSyncExternalStore(store.subscribe, store.getSnapshot);
      return fn === apiState.list ? rows : undefined;
    },
    useMutation: (fn: unknown) => {
      if (fn === apiState.route) {
        return async (args: Record<string, unknown>) => {
          routeCalls.push(args);
          const routedAt = Date.now();
          store.rows = [
            { _id: `r-${routedAt}`, confirmedAt: null, ...args, routedAt },
            ...store.rows,
          ];
          store.emit();
          return { ok: true, routedAt };
        };
      }
      if (fn === apiState.confirm) {
        return async ({ routeId }: { routeId: string }) => {
          store.rows = store.rows.map((r) =>
            r._id === routeId ? { ...r, confirmedAt: Date.now() } : r,
          );
          store.emit();
          return { ok: true };
        };
      }
      return async () => ({ ok: true });
    },
  };
});

vi.mock("sonner", () => toastMock);

function makeTerminal(overrides: Partial<TradingTerminal> = {}) {
  return {
    broker: "pocketoption",
    riskAmount: 10,
    effectiveRiskAmount: 10,
    payoutPct: 85,
    timeframe: { id: "1m", label: "1m", seconds: 60 },
    openTrade: null,
    signal: { direction: "BUY" },
    autoRoute: false,
    toggleAutoRoute: vi.fn(),
    ...overrides,
  } as unknown as TradingTerminal;
}

describe("TradeThroughPanel", () => {
  afterEach(() => {
    cleanup();
    toastMock.toast.mockClear();
    store.rows = [];
    routeCalls.length = 0;
  });

  it("renders the exact order ticket for the next execution", () => {
    render(<TradeThroughPanel t={makeTerminal()} />);
    expect(screen.getByTestId("trade-through-panel")).toBeInTheDocument();
    expect(screen.getByText(/BUY Gold OTC/)).toBeInTheDocument();
    expect(screen.getByText("$10.00")).toBeInTheDocument();
    expect(screen.getByText("1m")).toBeInTheDocument();
    expect(screen.getByText("~85%")).toBeInTheDocument();
    expect(screen.getByText(/cabinet-confirmed, no API/)).toBeInTheDocument();
  });

  it("cannot route before a direction exists", () => {
    render(<TradeThroughPanel t={makeTerminal({ signal: null })} />);
    expect(screen.getByText(/BUY\/SELL Gold OTC/)).toBeInTheDocument();
    expect(screen.getByTestId("route-to-broker")).toBeDisabled();
    expect(screen.getByTestId("route-to-broker")).toHaveAttribute(
      "title",
      expect.stringContaining("Waiting for a signal"),
    );
  });

  it("routes the ticket: opens the cabinet, persists it, stamps the receipt", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<TradeThroughPanel t={makeTerminal()} />);

    fireEvent.click(screen.getByTestId("route-to-broker"));

    // Opens the active broker's portal (Pocket Option cabinet).
    expect(open).toHaveBeenCalledWith(
      "https://pocketoption.com/en/cabinet",
      "_blank",
      "noopener,noreferrer",
    );
    // Persists the EXACT ticket the machine will place.
    expect(routeCalls).toEqual([
      {
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        pair: "Gold OTC",
        direction: "BUY",
        amount: 10,
        payoutPct: 85,
        expirySeconds: 60,
      },
    ]);
    // Confirms the route with a toast once the persisted mutation resolves.
    await waitFor(() =>
      expect(toastMock.toast).toHaveBeenCalledWith(
        expect.stringContaining("routed to POCKET OPTION"),
      ),
    );
    // The persisted receipt shows up with the routed time.
    expect(
      await screen.findByText(/Routed \d{2}:\d{2}:\d{2} · confirm in cabinet/),
    ).toBeInTheDocument();
    // The persisted history row renders with the confirm action.
    expect(
      await screen.findByRole("button", { name: /mark confirmed/i }),
    ).toBeInTheDocument();
    open.mockRestore();
  });

  it("marks a routed ticket as confirmed", async () => {
    render(<TradeThroughPanel t={makeTerminal()} />);
    fireEvent.click(screen.getByTestId("route-to-broker"));
    const confirmBtn = await screen.findByRole("button", {
      name: /mark confirmed/i,
    });
    fireEvent.click(confirmBtn);
    // The receipt AND the history row flip to confirmed once the backend
    // patches the row — no unconfirmed action remains.
    expect((await screen.findAllByText(/confirmed/)).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /mark confirmed/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the SELL ticket for a sell signal", () => {
    render(
      <TradeThroughPanel
        t={makeTerminal({
          signal: { direction: "SELL" } as unknown as TradingTerminal["signal"],
          payoutPct: 90,
          effectiveRiskAmount: 25,
        })}
      />,
    );
    expect(screen.getByText(/SELL Gold OTC/)).toBeInTheDocument();
    expect(screen.getByText("$25.00")).toBeInTheDocument();
    expect(screen.getByText("~90%")).toBeInTheDocument();
  });

  it("reflects the open trade's direction when one is running", () => {
    render(
      <TradeThroughPanel
        t={makeTerminal({
          signal: null,
          openTrade: {
            direction: "SELL",
            pair: "Gold OTC",
            amount: 8,
          } as unknown as TradingTerminal["openTrade"],
        })}
      />,
    );
    expect(screen.getByText(/SELL Gold OTC/)).toBeInTheDocument();
  });

  it("toggles auto-route through the terminal", () => {
    const toggleAutoRoute = vi.fn();
    render(<TradeThroughPanel t={makeTerminal({ toggleAutoRoute })} />);
    expect(screen.getByText("Auto-route executions")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("auto-route-switch"));
    expect(toggleAutoRoute).toHaveBeenCalled();
  });
});
