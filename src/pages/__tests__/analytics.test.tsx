// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The generated Convex api is a single `anyApi` Proxy that returns itself for
// every path, so references can't be compared. Replace it with a path-keyed
// proxy so the convex mock can tell the settings query/upsert apart.
const apiSentinels = vi.hoisted(() => {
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
      settings: { get: object; upsert: object };
      trades: { list: object };
    };
    signals: { list: object };
    guardEvents: { list: object };
  };
  return {
    api,
    settingsGet: api.trading.settings.get,
    settingsUpsert: api.trading.settings.upsert,
    tradesList: api.trading.trades.list,
    signalsList: api.signals.list,
    guardEventsList: api.guardEvents.list,
  };
});

// Seeded settings doc: broker + per-context guide memory (so the matrix shows
// explicit amber cells and clicking a cell persists a cycled gate).
const settingsDoc = vi.hoisted(() => ({
  _id: "settings-1",
  mode: "manual",
  confidenceGate: 90,
  confidenceByBroker: { pocketoption: 75 },
  confidenceByTimeframe: { "pocketoption:30s": 75, "quotex:1m": 85 },
}));

// Seeded settled trades so the pipeline playback renders its stages. Mutable
// so the smoke test can exercise the no-data path too.
const tradeRows = vi.hoisted(() =>
  [] as {
    _id: string;
    status: string;
    result: number;
    openedAt: number;
    expirySeconds: number;
    broker: string;
    direction: string;
    confidence: number;
    dissent?: number;
    mode?: "auto" | "manual";
    entryVolatility?: number;
  }[],
);
// Populate once at module load.
tradeRows.push(
  {
    _id: "t-1",
    status: "win",
    result: 8.5,
    openedAt: Date.now() - 60_000,
    expirySeconds: 60,
    broker: "pocketoption",
    direction: "BUY",
    confidence: 91,
    entryVolatility: 0.7,
  },
  {
    _id: "t-2",
    status: "loss",
    result: -10,
    openedAt: Date.now() - 120_000,
    expirySeconds: 30,
    broker: "quotex",
    direction: "SELL",
    confidence: 72,
    entryVolatility: 1.4,
  },
);

// Captures every settings upsert the guide-memory matrix fires.
const upsertCalls = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("convex/react", () => ({
  useQuery: (fn: unknown) => {
    if (fn === apiSentinels.settingsGet) return settingsDoc;
    if (fn === apiSentinels.tradesList) return tradeRows;
    return undefined;
  },
  useMutation: (fn: unknown) => {
    if (fn === apiSentinels.settingsUpsert) {
      return async (patch: Record<string, unknown>) => {
        upsertCalls.push(patch);
      };
    }
    return async () => {};
  },
  useAction: () => async () => [],
  useConvex: () => ({}),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: apiSentinels.api,
  internal: apiSentinels.api,
  components: {},
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { name: "Tester", email: "tester@binary.ai" },
    signOut: vi.fn(),
  }),
}));

// Analytics reads guard filters from the URL — provide a controllable stub.
vi.mock("react-router", () => ({
  Link: ({
    to,
    children,
    ...rest
  }: { to: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useSearchParams: () => [new URLSearchParams(), () => {}],
}));

import Analytics from "@/pages/Analytics";

describe("Analytics smoke test", () => {
  beforeEach(() => {
    // Reset to the seeded two-trade state for the playback/matrix tests.
    tradeRows.length = 0;
    tradeRows.push(
      {
        _id: "t-1",
        status: "win",
        result: 8.5,
        openedAt: Date.now() - 60_000,
        expirySeconds: 60,
        broker: "pocketoption",
        direction: "BUY",
        confidence: 91,
        entryVolatility: 0.7,
      },
      {
        _id: "t-2",
        status: "loss",
        result: -10,
        openedAt: Date.now() - 120_000,
        expirySeconds: 30,
        broker: "quotex",
        direction: "SELL",
        confidence: 72,
        dissent: 45,
        entryVolatility: 1.4,
      },
    );
  });

  afterEach(() => {
    cleanup();
    upsertCalls.length = 0;
  });

  it("renders the analytics chrome with no data", async () => {
    // Exercise the no-data path: empty trades (playback + charts empty states).
    tradeRows.length = 0;
    render(<Analytics />);

    // Header chrome.
    expect(screen.getByText("ANALYTICS")).toBeInTheDocument();
    expect(screen.getByText("Back to terminal")).toBeInTheDocument();

    // Today's session strip.
    expect(screen.getByText("Today's P/L")).toBeInTheDocument();
    expect(screen.getByText("Payout guard min")).toBeInTheDocument();

    // Summary grid.
    expect(screen.getByText("Total trades")).toBeInTheDocument();
    expect(screen.getByText("Win rate")).toBeInTheDocument();
    expect(screen.getByText("Net P/L")).toBeInTheDocument();

    // Chart cards.
    expect(screen.getByText("Equity curve")).toBeInTheDocument();
    expect(screen.getByText("Win rate by timeframe")).toBeInTheDocument();
    expect(screen.getByText("7-day P&L")).toBeInTheDocument();
    expect(screen.getByText("Payout by timeframe")).toBeInTheDocument();
    expect(screen.getByText("Payout guard holds · 7 days")).toBeInTheDocument();
    expect(screen.getByText("30-day guard savings trend")).toBeInTheDocument();
    expect(screen.getByText("Agent accuracy on traded signals")).toBeInTheDocument();
    expect(screen.getByText("Consensus vs outcome")).toBeInTheDocument();

    // Empty states.
    expect(
      screen.getByText("No settled trades in this scope yet."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No payout-guard holds recorded yet."),
    ).toBeInTheDocument();

    // Guard filter row still works as a no-op (no crashes on interaction).
    fireEvent.click(screen.getByText("SELL"));
    expect(
      screen.getByText("No payout-guard holds recorded yet."),
    ).toBeInTheDocument();

    // App footer line at the extreme bottom.
    expect(screen.getByText("© Powered by SHCS")).toBeInTheDocument();
  });

  it("renders the execution pipeline session playback over settled trades", async () => {
    render(<Analytics />);

    // Card chrome.
    expect(
      screen.getByText("Execution pipeline · session playback"),
    ).toBeInTheDocument();

    // All five replay stages are present.
    for (const id of ["scan", "guide", "mechanism", "execute", "settle"]) {
      expect(screen.getByTestId(`playback-stage-${id}`)).toBeInTheDocument();
    }

    // Trades are sorted chronologically; the playback replays the most recent
    // window, starting at the newest trade (t-2, SELL loss) with its detail.
    expect(screen.getByText(/SELL Gold OTC/)).toBeInTheDocument();
    expect(screen.getByText(/1\/2/)).toBeInTheDocument();

    // Replay controls exist (aria-labels drive the accessible names).
    expect(
      screen.getByRole("button", { name: "Play playback" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Previous trade" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next trade" })).toBeInTheDocument();

    // Speed control — 0.5× / 1× / 2×, 1× active by default.
    expect(
      screen.getByRole("button", { name: "Replay speed 0.5×" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Replay speed 1×" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Scrubbing forward updates the active detail to the other trade (the
    // AnimatePresence swap settles asynchronously).
    fireEvent.click(screen.getByRole("button", { name: "Next trade" }));
    await waitFor(() =>
      expect(screen.getByText(/BUY Gold OTC/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/2\/2/)).toBeInTheDocument();
  });

  it("win-rate-by-mode card splits auto vs manual execution", () => {
    // Seed a manual trade alongside the auto ones.
    tradeRows.push({
      _id: "t-3",
      status: "win",
      result: 8,
      openedAt: Date.now() - 30_000,
      expirySeconds: 60,
      broker: "pocketoption",
      direction: "BUY",
      confidence: 93,
      mode: "manual",
    });
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by mode").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByText(/Auto/)).toBeInTheDocument();
    expect(card.getByText(/Manual/)).toBeInTheDocument();
    // t-1 (win) + t-2 (loss) are auto → 50%; t-3 (win) is manual → 100%.
    expect(card.getByText("50%")).toBeInTheDocument();
    expect(card.getByText("100%")).toBeInTheDocument();
    // The mode breakdown surfaces as a chart too — the recharts block
    // renders inside the card alongside the rows, with a P&L trend legend.
    expect(card.getByTestId("mode-chart")).toBeInTheDocument();
    expect(card.getByText("Win rate %")).toBeInTheDocument();
    expect(card.getByText("Net P/L $")).toBeInTheDocument();
  });

  it("win-rate-by-confidence-tier card validates the consensus guide", () => {
    // t-1 (91), t-2 (72), t-3 (93) → 90+ (t-1 win, t-3 win) and 70–74 (t-2 loss).
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by confidence tier").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByTestId("tier-chart")).toBeInTheDocument();
    // Both populated tiers show with their win rates and trade counts.
    expect(card.getByText("90+%")).toBeInTheDocument();
    expect(card.getByText("70–74%")).toBeInTheDocument();
    expect(card.getByText("100%")).toBeInTheDocument();
    expect(card.getByText("0%")).toBeInTheDocument();
    expect(card.getAllByText(/1 trades/)).toHaveLength(2);
  });

  it("win-rate-by-broker card lists the connected brokers with net P&L", () => {
    // t-1 + t-3 → pocketoption (2 trades, both wins → 100%, +16); t-2 → quotex.
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by broker").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByTestId("broker-breakdown")).toBeInTheDocument();
    expect(card.getByText(/POCKET OPTION/)).toBeInTheDocument();
    expect(card.getByText(/QUOTEX/)).toBeInTheDocument();
    expect(card.getByText("+$8.50")).toBeInTheDocument();
    expect(card.getByText("−$10.00")).toBeInTheDocument();
  });

  it("win-rate-by-dissent card proves split boards lose more", () => {
    // t-1 (dissent 0, win) → 0–9% (100%); t-2 (dissent 45, loss) → 40%+ (0%).
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by dissent").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByTestId("dissent-chart")).toBeInTheDocument();
    expect(card.getByText("0–9%")).toBeInTheDocument();
    expect(card.getByText("40%+")).toBeInTheDocument();
    expect(card.getByText("100%")).toBeInTheDocument();
    expect(card.getByText("0%")).toBeInTheDocument();
    expect(card.getAllByText(/1 trades/)).toHaveLength(2);
  });

  it("win-rate-by-volatility card buckets calm vs choppy regimes and the header chip shows the average", () => {
    // t-1 (vol 0.7, win) → Calm (100%); t-2 (vol 1.4, loss) → Choppy (0%).
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by volatility").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByTestId("volatility-chart")).toBeInTheDocument();
    expect(card.getByText("Calm <0.85×")).toBeInTheDocument();
    expect(card.getByText("Choppy >1.15×")).toBeInTheDocument();
    expect(card.getByText("100%")).toBeInTheDocument();
    expect(card.getByText("0%")).toBeInTheDocument();
    // Header regime chip — avg entry volatility (0.7 + 1.4) / 2 = 1.05 → Normal.
    const regime = screen.getByTestId("analytics-vol-regime");
    expect(regime.textContent).toContain("Normal");
    expect(regime.textContent).toContain("1.05×");
  });

  it("7-day dissent trend card renders the daily average dissent", () => {
    // Both seeded trades opened today — t-1 (dissent 0) + t-2 (dissent 45)
    // → today's average dissent is ~23 (round(22.5)); earlier days read 0.
    render(<Analytics />);

    const cardEl = screen.getByText("7-day dissent trend").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    expect(card.getByTestId("dissent-trend-chart")).toBeInTheDocument();
    expect(
      card.getByText(/Rose days are heavily split boards/),
    ).toBeInTheDocument();
  });

  it("win-rate-by-timeframe card shows the chart with a P&L legend", () => {
    render(<Analytics />);

    const cardEl = screen.getByText("Win rate by timeframe").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    const card = within(cardEl);
    // The recharts block renders alongside the win-rate bars, tagged for the
    // browser-check (recharts ResponsiveContainer renders nothing measurable
    // in jsdom, so we assert the block + the legend it carries).
    expect(card.getByTestId("timeframe-chart")).toBeInTheDocument();
    expect(card.getByText("Win rate %")).toBeInTheDocument();
    expect(card.getByText("Net P/L $")).toBeInTheDocument();
  });

  it("persists the playback speed via settings upsert", async () => {
    render(<Analytics />);

    // 1× is the active (default) speed.
    expect(screen.getByRole("button", { name: "Replay speed 1×" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Selecting 2× persists a settings upsert.
    fireEvent.click(screen.getByRole("button", { name: "Replay speed 2×" }));
    await waitFor(() =>
      expect(upsertCalls.some((c) => c.playbackSpeed === 2)).toBe(true),
    );
  });

  it("guide memory matrix shows every broker × timeframe cell as a draggable slider", () => {
    render(<Analytics />);

    expect(screen.getByText("Confidence guide memory")).toBeInTheDocument();

    // Explicit memory cell shows its remembered gate for pocketoption:30s.
    expect(screen.getByTestId("guide-cell-pocketoption-30s")).toHaveTextContent(
      "≥75%",
    );

    // A fresh context inherits the global default.
    expect(screen.getByTestId("guide-cell-quotex-10s")).toHaveTextContent(
      "≥90%",
    );

    // Every cell is a draggable slider (role=slider) — not a click-to-cycle
    // button — with the guide's 70–90 range at step 5.
    const slider = within(
      screen.getByTestId("guide-cell-pocketoption-30s"),
    ).getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemin", "70");
    expect(slider).toHaveAttribute("aria-valuemax", "90");
    expect(slider).toHaveAttribute("aria-valuenow", "75");
  });

  it("dragging a guide-memory cell persists the snapped gate", async () => {
    render(<Analytics />);

    // Drag the pocketoption:30s slider from 75 to 80 via keyboard (ArrowRight
    // = one 5-point step) — the commit persists a per-context memory update.
    const slider = within(
      screen.getByTestId("guide-cell-pocketoption-30s"),
    ).getByRole("slider");
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.keyUp(slider, { key: "ArrowRight" });

    await waitFor(() => expect(upsertCalls.length).toBeGreaterThan(0));
    const patch = upsertCalls[upsertCalls.length - 1];
    expect(patch).toEqual({
      confidenceByTimeframe: { "pocketoption:30s": 80, "quotex:1m": 85 },
    });
  });
});
