// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TradePanel } from "@/components/dashboard/TradePanel";
import { TIMEFRAMES, TRADE_PAIR } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { LIVE_QUOTE_STALE_MS, SimulatedMarket } from "@/lib/market";
import { QUANTORA_BREAK_EVEN_SHARE, quantoraSignals } from "@/lib/quantora";

// TradePanel embeds the trade-through panel, which reads the persisted route
// list. This suite renders without a Convex client, so stub the client
// (query → empty list, mutations → no-ops) — infrastructure only.
vi.mock("@/convex/_generated/api", () => ({
  api: {
    trading: { tradeRoutes: { list: {}, route: {}, confirm: {} } },
    subscriptions: { myAccess: {} },
  },
  internal: {},
  components: {},
}));
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => async () => ({ ok: true }),
}));

/** Minimal terminal shape that renders TradePanel without crashing. */
function stubTerminal(over: Partial<TradingTerminal> = {}): TradingTerminal {
  return {
    mode: "manual",
    openTrade: null,
    placing: false,
    selectedAccount: { balance: 1000 } as TradingTerminal["selectedAccount"],
    riskAmount: 10,
    running: false,
    threshold: 90,
    toggleRunning: vi.fn(),
    timeframe: { id: "30s", label: "30S", seconds: 30 } as TradingTerminal["timeframe"],
    timeframeId: "30s",
    changeTimeframe: vi.fn(),
    changeRiskAmount: vi.fn(),
    confidenceGate: 90,
    changeConfidenceGate: vi.fn(),
    minPayout: 80,
    changeMinPayout: vi.fn(),
    payoutPct: 85,
    alertsEnabled: true,
    toggleAlerts: vi.fn(),
    dailyTarget: 0,
    changeDailyTarget: vi.fn(),
    dailyStop: 0,
    changeDailyStop: vi.fn(),
    dailyOrderBudgetEnabled: true,
    toggleDailyOrderBudget: vi.fn(),
    dailyOrderLimit: 10,
    changeDailyOrderLimit: vi.fn(),
    ordersToday: 0,
    buyBtnRef: { current: null } as unknown as React.RefObject<HTMLButtonElement>,
    sellBtnRef: { current: null } as unknown as React.RefObject<HTMLButtonElement>,
    registerBuyBtn: vi.fn(),
    registerSellBtn: vi.fn(),
    placeTrade: vi.fn(),
    now: Date.now(),
    lastResult: null,
    feedMode: "simulated",
    signal: null,
    maxDissent: 40,
    changeMaxDissent: vi.fn(),
    ...over,
  } as unknown as TradingTerminal;
}

describe("TradePanel manual trade entry", () => {
  afterEach(cleanup);

  it("shows the manual entry form with asset, expiry and amount", () => {
    render(<TradePanel t={stubTerminal()} />);

    expect(screen.getByText("Manual trade entry")).toBeInTheDocument();
    expect(screen.getByText("Gold OTC")).toBeInTheDocument();
    // Multi-pair support replaced the old "only pair in v1" tag — the pair row
    // now shows the active pair with its config label only when it differs.
    // Every timeframe chip renders (the trade-through ticket also shows the
    // active expiry, so anchor on the chips' unique aria-labels).
    expect(screen.getByRole("button", { name: "Manual expiry 10S" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual expiry 30S" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual expiry 1M" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual expiry 3M" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual expiry 5M" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual expiry 10M" })).toBeInTheDocument();
    // Amount reflects the terminal risk amount (the risk quick-chips also
    // show $10, so multiple matches are expected).
    expect(screen.getAllByText("$10").length).toBeGreaterThan(0);
  });

  it("switches the expiry through the terminal changeTimeframe", () => {
    const changeTimeframe = vi.fn();
    render(<TradePanel t={stubTerminal({ changeTimeframe })} />);

    fireEvent.click(screen.getByRole("button", { name: "Manual expiry 1M" }));
    expect(changeTimeframe).toHaveBeenCalledWith("1m");
  });

  it("steps the amount up/down through the terminal risk amount", () => {
    const changeRiskAmount = vi.fn();
    render(<TradePanel t={stubTerminal({ changeRiskAmount })} />);

    fireEvent.click(screen.getByText("−"));
    expect(changeRiskAmount).toHaveBeenCalledWith(9);
    fireEvent.click(screen.getByText("+"));
    expect(changeRiskAmount).toHaveBeenCalledWith(11);
  });

  it("renders the dissent guard with the active opposition cap", () => {
    render(<TradePanel t={stubTerminal({ maxDissent: 30 })} />);

    expect(screen.getByText("Dissent guard (max opposition)")).toBeInTheDocument();
    // The active cap is highlighted; the others render too.
    const chips = [20, 30, 40, 50, 60];
    for (const v of chips) {
      expect(screen.getByTitle(`Hold when ${v}% of agent weight opposes the direction`)).toBeInTheDocument();
    }
    // Copy references the active cap.
    expect(screen.getByText(/if 30% of agent weight opposes the direction/)).toBeInTheDocument();
  });

  it("renders the spike guard with threshold chips and wires the toggle", () => {
    const toggleSpikeGuard = vi.fn();
    const changeSpikeVolThreshold = vi.fn();
    render(
      <TradePanel
        t={stubTerminal({
          spikeGuardEnabled: true,
          spikeVolThreshold: 1.6,
          toggleSpikeGuard,
          changeSpikeVolThreshold,
        })}
      />,
    );

    expect(screen.getByText("Volatility spike guard")).toBeInTheDocument();
    expect(screen.getByText("Hold spikes ahead")).toBeInTheDocument();
    // Threshold chips route through changeSpikeVolThreshold.
    fireEvent.click(screen.getByTitle("Hold when live volatility spikes above 1.4×"));
    expect(changeSpikeVolThreshold).toHaveBeenCalledWith(1.4);
    // The toggle flips the guard.
    fireEvent.click(screen.getByTestId("spike-guard-switch"));
    expect(toggleSpikeGuard).toHaveBeenCalled();
  });

  it("shows the app's own broker-neutral Quantora engine, with no external link", () => {
    render(<TradePanel t={stubTerminal()} />);

    // The card is the app's own engine, not a link-out-only mirror.
    expect(screen.getByTestId("quantora-panel")).toBeInTheDocument();
    expect(screen.getByText(/Quantora AI — app engine/)).toBeInTheDocument();
    // No external product link — the panel stays inside the app.
    expect(screen.queryByTestId("quantora-link")).toBeNull();
    expect(
      screen.queryByText(/External product/i),
    ).toBeNull();
    // The honest limit stays visible: digit contracts are signals for every
    // broker and are never auto-routed.
    expect(
      screen.getByText(/Digit contracts \(Even\/Odd, Over\/Under,/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Every broker gets the/)).toBeInTheDocument();
  });

  it("shows the volume-scaled stake chip and never exceeds the configured amount", () => {
    render(
      <TradePanel
        t={stubTerminal({
          riskAmount: 10,
          effectiveRiskAmount: 7,
          volatilityRatio: 1.6,
        })}
      />,
    );

    const chip = screen.getByTestId("adaptive-risk-amount");
    expect(chip.textContent).toContain("$7");
    expect(chip.textContent).toContain("1.60×");
    expect(
      screen.getByText(/never risks more than your configured amount/),
    ).toBeInTheDocument();
  });

  it("shows the adaptive payout-guard chip and gates on the effective minimum", () => {
    render(
      <TradePanel
        t={stubTerminal({
          payoutPct: 78,
          minPayout: 80,
          effectiveMinPayout: 84,
          volatilityRatio: 1.6,
        })}
      />,
    );

    const chip = screen.getByTestId("adaptive-payout-guard");
    expect(chip.textContent).toContain("84%");
    expect(chip.textContent).toContain("1.60×");
    // Payout (78%) is below the effective minimum (84%) → held copy.
    expect(screen.getByText(/below the guard/)).toBeInTheDocument();
  });

  it("shows the broker × timeframe context chip and adaptive dissent cap", () => {
    render(
      <TradePanel
        t={stubTerminal({
          broker: "pocketoption",
          volatilityRatio: 1.4,
          effectiveMaxDissent: 35,
        })}
      />,
    );

    const chip = screen.getByTestId("dissent-context-chip");
    expect(chip.textContent).toContain("POCKET OPTION");
    expect(chip.textContent).toContain("30S");
    const cap = screen.getByTestId("adaptive-dissent-cap");
    expect(cap.textContent).toContain("35%");
    expect(cap.textContent).toContain("1.40×");
  });

  it("updates the dissent cap through changeMaxDissent", () => {
    const changeMaxDissent = vi.fn();
    render(<TradePanel t={stubTerminal({ changeMaxDissent })} />);

    fireEvent.click(
      screen.getByTitle("Hold when 50% of agent weight opposes the direction"),
    );
    expect(changeMaxDissent).toHaveBeenCalledWith(50);
  });

  it("clamps the amount at the $1 minimum", () => {
    const changeRiskAmount = vi.fn();
    render(
      <TradePanel t={stubTerminal({ riskAmount: 1, changeRiskAmount })} />,
    );

    fireEvent.click(screen.getByText("−"));
    expect(changeRiskAmount).toHaveBeenCalledWith(1);
  });

  it("offers one-click trade-through on the open trade: cabinet + exact ticket", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(
      <TradePanel
        t={stubTerminal({
          broker: "quotex",
          openTrade: {
            direction: "SELL",
            pair: "Gold OTC",
            amount: 25,
            payoutPct: 85,
            expirySeconds: 60,
          } as unknown as TradingTerminal["openTrade"],
        })}
      />,
    );

    fireEvent.click(screen.getByTestId("one-click-trade-through"));
    // One click opens the active broker's cabinet …
    expect(open).toHaveBeenCalledWith(
      "https://qxbroker.io/en/sign-in",
      "_blank",
      "noopener,noreferrer",
    );
    // … and the ticket is persisted through the route mutation (stubbed).
    expect(screen.getByText(/One-click to QUOTEX/)).toBeInTheDocument();
    open.mockRestore();
  });

  it("labels the settlement as terminal-only with a cabinet confirm action", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(
      <TradePanel
        t={stubTerminal({
          broker: "pocketoption",
          lastResult: {
            won: true,
            profit: 8,
            amount: 10,
            direction: "BUY",
            at: Date.now(),
            pair: "Gold OTC",
          },
        })}
      />,
    );

    // The confirmation-only indicator is explicit — settlement ≠ broker move.
    expect(
      screen.getByText(/Ledger settled · terminal-only/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("settlement-confirm-cabinet"));
    expect(open).toHaveBeenCalledWith(
      "https://pocketoption.com/en/cabinet",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("shows the app's own Quantora board and toggles its auto-trade switch", () => {
    const toggleQuantoraAuto = vi.fn();
    const base = {
      direction: null,
      confidence: 0,
      edge: 0,
      sample: 60,
      reason: "needs more prices",
      brokers: ["deriv"],
      autoRoutable: false,
    };
    render(
      <TradePanel
        t={stubTerminal({
          broker: "deriv",
          quantoraAutoEnabled: false,
          toggleQuantoraAuto,
          quantora: [
            {
              ...base,
              contract: "RISE_FALL",
              label: "Rise / Fall",
              side: "RISE",
              direction: "BUY",
              confidence: 88,
              reason: "EMA(8) is above EMA(21) by 1.20 ATR",
              brokers: ["pocketoption", "quotex", "iqoption", "instaforex", "exnova", "deriv", "headway"],
              autoRoutable: true,
            },
            { ...base, contract: "EVEN_ODD", label: "Even / Odd", side: "EVEN" },
            { ...base, contract: "OVER_UNDER", label: "Over / Under", side: "HOLD" },
            { ...base, contract: "MATCH_DIFFER", label: "Match / Differ", side: "HOLD" },
          ],
        })}
      />,
    );

    expect(screen.getByTestId("quantora-panel")).toBeInTheDocument();
    // Every contract family has a live read …
    for (const id of ["RISE_FALL", "EVEN_ODD", "OVER_UNDER", "MATCH_DIFFER"]) {
      expect(screen.getByTestId(`quantora-signal-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("quantora-signal-RISE_FALL")).toHaveTextContent("RISE");
    // A real read names its ticket. The Rise/Fall read is the routable one…
    expect(screen.getByTestId("quantora-signal-RISE_FALL")).toHaveTextContent(
      /auto-routable ticket/,
    );
    // …and a HOLD row carries no ticket line at all, neither routable nor the
    // digit signal note, because the engine offers no ticket on a hold.
    for (const id of ["OVER_UNDER", "MATCH_DIFFER"]) {
      const holdRow = screen.getByTestId(`quantora-signal-${id}`);
      expect(holdRow).toHaveTextContent("HOLD");
      expect(holdRow).not.toHaveTextContent(/auto-routable ticket/);
      expect(holdRow).not.toHaveTextContent(/signal only/);
    }
    // … and the switch is wired to the terminal's persisted toggle.
    fireEvent.click(screen.getByTestId("quantora-auto-switch"));
    expect(toggleQuantoraAuto).toHaveBeenCalledTimes(1);
  });

  it("holds every read on a stale quote and quotes the live-quote limit", () => {
    // Real engine on real seeded candles: a quote older than the limit must
    // come back as four HOLDs, not a guessed side.
    const market = new SimulatedMarket(
      7,
      TIMEFRAMES[TIMEFRAMES.length - 1].id,
      TRADE_PAIR,
    );
    market.seedHistory(160);
    const stale = quantoraSignals(
      market.history,
      TRADE_PAIR,
      60,
      LIVE_QUOTE_STALE_MS + 2_000,
    );
    expect(stale).toHaveLength(4);
    for (const s of stale) expect(s.side).toBe("HOLD");

    render(
      <TradePanel
        t={stubTerminal({
          broker: "pocketoption",
          quantora: stale,
          quantoraAutoEnabled: true,
        })}
      />,
    );

    // Every row shows the stale reason, so no row reads a stale price.
    for (const id of ["RISE_FALL", "EVEN_ODD", "OVER_UNDER", "MATCH_DIFFER"]) {
      expect(screen.getByTestId(`quantora-signal-${id}`)).toHaveTextContent(/stale/);
    }
    // The sentence quotes the same figure the engine gates on, not a copy.
    const seconds = LIVE_QUOTE_STALE_MS / 1000;
    const copy = (screen.getByTestId("quantora-panel").textContent ?? "").replace(
      /\s+/g,
      " ",
    );
    expect(copy).toContain(`A read older than ${seconds} s on a live feed holds`);
  });

  it("quotes the break-even bar from the engine constant", () => {
    // The auto line names the same bar the engine compares against, so a
    // constant change can never leave the panel saying the wrong number.
    render(
      <TradePanel
        t={stubTerminal({ broker: "pocketoption", quantoraAutoEnabled: true })}
      />,
    );
    const pct = Math.round(QUANTORA_BREAK_EVEN_SHARE * 1000) / 10;
    const copy = (screen.getByTestId("quantora-panel").textContent ?? "").replace(
      /\s+/g,
      " ",
    );
    expect(copy).toContain(
      `only a setup measured above the ${pct}% break-even bar`,
    );
  });
});
