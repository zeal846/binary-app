// @vitest-environment jsdom
/**
 * Terminal browser-check (DOM level).
 *
 * A real browser (Chrome/Chromium) is not available in this environment, so
 * this suite renders the full terminal page in jsdom and exercises the same
 * surfaces a manual browser pass would: the broker selector, the live-feed
 * toggle, the live-feed status readout, the deposit/withdraw funding links
 * that open the connected broker's cabinet, and the S-key balance-sync
 * shortcut.
 */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

// The suite exercises the full terminal (200ms ticker + 250ms engine loop +
// Radix menu animations). Under parallel-worker CPU load the default 1s async
// query window is too tight and produces intermittent "Unable to find an
// element" flakes — give every findBy*/waitFor a 5s window so timing variance
// never decides the outcome.
configure({ asyncUtilTimeout: 5000 });
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BROKERS } from "@/convex/lib/constants";

// The terminal is backed by Convex; every query resolves to "loading"
// (undefined → `?? []`) and every mutation/action is a no-op. The live-gold
// action returns [] → the poll reports "Feed unavailable.", which is exactly
// the degraded-live state the status readout renders.
//
// The accounts query is seeded so the demo/live balance cards (and the
// balance-sync shortcut) have real rows to act on.
const accountRows = vi.hoisted(() => [
  {
    _id: "demo-acc",
    broker: "pocketoption",
    accountType: "demo",
    balance: 50000,
    initialBalance: 50000,
    syncedAt: null as number | null,
  },
  {
    _id: "live-acc",
    broker: "pocketoption",
    accountType: "live",
    balance: 1000,
    initialBalance: 1000,
    syncedAt: null as number | null,
  },
]);

// Records every `place` mutation the terminal fires — the real proof that
// manual-mode button clicks (physical) and auto-mode calls (non-physical)
// both land on the same execution path, one trade at a time.
const placeCalls = vi.hoisted(() => [] as Record<string, unknown>[]);

// A manually-controlled gate for the place() mutation: the terminal awaits
// this promise, so a trade stays "placing" until the test releases it. This
// lets the suite prove the one-at-a-time guard while a trade is in flight.
const placeGate = vi.hoisted(() => {
  const pending: ((v: unknown) => void)[] = [];
  return {
    pending,
    release: (v: unknown) => {
      const resolve = pending.shift();
      if (resolve) resolve(v);
    },
  };
});

// The generated Convex api is a single `anyApi` Proxy that returns itself for
// every path, so references can't be compared. Replace it with a path-keyed
// proxy that returns a stable, distinct object per path — letting the convex
// mock tell the accounts query apart from the others.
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
      accounts: { list: object };
      trades: { place: object };
      settings: { get: object };
    };
    brokers: { catalog: object };
  };
  return {
    api,
    accountsList: api.trading.accounts.list,
    place: api.trading.trades.place,
    settingsGet: api.trading.settings.get,
    catalog: api.brokers.catalog,
  };
});

vi.mock("@/convex/_generated/api", () => ({
  api: apiSentinels.api,
  internal: apiSentinels.api,
  components: {},
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: unknown) => {
    if (fn === apiSentinels.accountsList) return accountRows;
    if (fn === apiSentinels.catalog) return [];
    // Backend state through the Convex client mock (infrastructure only): the
    // machine starts PAUSED so the 250ms engine loop can never sneak a
    // background auto-place into the suites' exact placeCalls assertions —
    // execution only ever happens through the test's own clicks.
    if (fn === apiSentinels.settingsGet) {
      return { _id: "settings-1", _creationTime: 0, running: false };
    }
    return undefined;
  },
  useMutation: (fn: unknown) => {
    if (fn === apiSentinels.place) {
      return async (args: Record<string, unknown>) => {
        placeCalls.push(args);
        // Stay in flight until the test releases the gate — proving the
        // one-at-a-time guard holds while a trade is being placed.
        await new Promise((resolve) => placeGate.pending.push(resolve));
        return { tradeId: "t-1" };
      };
    }
    return async () => {};
  },
  useAction: () => async () => [],
  useConvex: () => ({}),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { name: "Tester", email: "tester@binary.ai" },
    signOut: vi.fn(),
  }),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    Link: ({
      to,
      children,
      ...rest
    }: { to: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
  };
});

// Keep sonner's bare toast() out of jsdom — the Toaster itself only renders
// from main.tsx, which this page test never mounts. The terminal's entry
// guards report every hold through toast.error(...), so the mock carries the
// full method surface and stays assertable.
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
}));

// The manual-entry quintet guard consults the 5-indicator panel before
// placing — and the simulated feed's RANDOM seed would make that panel's
// verdict flap between runs, flipping the guard mid-assertion. The panel is
// therefore stubbed: inconclusive by default (never blocks, which is what the
// button→place wiring below proves deterministically), while individual tests
// point it at a direction to exercise the guard itself. Only THIS module's
// exports are replaced — signal-engine's internal quintet reads (board vote +
// arbitration veto) keep the real implementation.
const quintetStub = vi.hoisted(() => ({
  direction: null as "BUY" | "SELL" | null,
}));

vi.mock("@/lib/signal-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signal-engine")>();
  return {
    ...actual,
          quintetVerdict: (_candles: Parameters<typeof actual.quintetVerdict>[0]) => {
      if (quintetStub.direction === null) {
        return {
          direction: "HOLD" as const,
          strength: 0,
          agreement: 0,
          conclusive: false,
          reason: "Panel stubbed inconclusive for the DOM suite",
          indicators: [],
        };
      }
      return {
        direction: quintetStub.direction,
        strength: 85,
        agreement: 4,
        conclusive: true,
        reason: null,
        indicators: [],
      };
    },
  };
});

import Dashboard from "@/pages/Dashboard";
import { toast } from "sonner";

describe("Terminal browser-check", () => {
  afterEach(() => {
    cleanup();
    placeCalls.length = 0;
    placeGate.pending.length = 0;
  });

  // The dashboard runs a 200ms ticker + 250ms engine loop; under
  // parallel-worker load the whole suite needs headroom beyond the default
  // 5s per-test cap (which a slow first render can blow through).
  beforeEach(() => {
    vi.setConfig({ testTimeout: 20000, hookTimeout: 15000 });
  });

  // Radix menus open on pointerdown; under parallel-worker load the open can
  // occasionally be swallowed by the 200ms ticker re-render, so retry until
  // the menu content is actually visible instead of relying on one event.
  const openBrokerMenu = async (label: string) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fireEvent.pointerDown(screen.getByRole("button", { name: label }));
      try {
        await screen.findByRole("menuitem", { name: /quotex/i }, { timeout: 1200 });
        return;
      } catch {
        // menu didn't open this attempt — fire again
      }
    }
    await screen.findByRole("menuitem", { name: /quotex/i });
  };

  // The backend-state mock starts the machine PAUSED (so the engine loop can
  // never sneak background trades into placeCalls assertions) — tests that
  // assert the machine's RUNNING copy engage it explicitly first.
  const startMachine = () => {
    const panel = screen
      .getByText("Trade Execution")
      .closest('[data-slot="card"]') as HTMLElement;
    fireEvent.click(within(panel).getByRole("button", { name: "Start" }));
  };

  it("broker selector lists all seven connected brokers", async () => {
    render(<Dashboard />);

    // Trigger shows the active (default) broker. Exact-name match: the
    // balance card's pencil button also carries the broker label in its
    // accessible name ("Match POCKET OPTION cabinet balance").
    await openBrokerMenu("POCKET OPTION");

    // Every catalog broker appears in the dropdown (the active one shows in
    // both the trigger and the menu, so assert at least one instance each).
    for (const b of BROKERS) {
      expect((await screen.findAllByText(b.label)).length).toBeGreaterThan(0);
    }
  });

  it("demo mode keeps the SIMULATED feed until the demo balance syncs — then auto-flips to the real-time DEMO feed", async () => {
    render(<Dashboard />);

    // Simulated by default (demo mode, demo balance not matched yet).
    expect(screen.getByText("Live market feed · Gold OTC")).toBeInTheDocument();
    expect(
      screen.getByText(/Demo environment with a simulated feed/),
    ).toBeInTheDocument();

    // In demo mode an unsynced demo account can never stay on the LIVE feed
    // — the automated toggle honestly reverts to SIMULATED.
    fireEvent.click(
      screen.getByTitle(
        "Stream real XAU/USD gold prices on the live account (server polled)",
      ),
    );
    expect(
      await screen.findByText(/Demo environment with a simulated feed/),
    ).toBeInTheDocument();

    // Sync the demo balance to the connected broker (S) → the feed auto-flips
    // from SIMULATED to the dynamic real-time DEMO feed, with no reload.
    accountRows[0].syncedAt = Date.now();
    expect(
      await screen.findByText(/Real demo — matched to POCKET OPTION demo balance/),
    ).toBeInTheDocument();
    expect((await screen.findAllByText("DEMO FEED")).length).toBeGreaterThan(0);
    expect(
      await screen.findByText(/Real-time gold feed/),
    ).toBeInTheDocument();

    // Reset so later tests see the unsynced default again.
    accountRows[0].syncedAt = null;
  });

  it("the LIVE account streams the real gold feed and surfaces the live status readout", async () => {
    render(<Dashboard />);

    // Switch to the LIVE account — the automated toggle engages the real-time
    // gold feed the moment the live account is active.
    fireEvent.click(
      within(screen.getByRole("banner")).getByRole("button", { name: /^live$/i }),
    );

    // Trade panel footnote flips to the real-time wording…
    expect(await screen.findByText(/Real-time gold feed/)).toBeInTheDocument();

    // …and the account strip reports the live feed state (degraded here
    // because the mocked action returns no price → holds the last price).
    expect(
      await screen.findByText(/Live feed .*holding last price/),
    ).toBeInTheDocument();
  });

  it("feed gate holds trades on standby until the broker balance is synchronously connected", async () => {
    render(<Dashboard />);

    // Simulated feed + local demo account → trades are allowed by the gate.
    expect(
      screen.getByText(/Demo environment with a simulated feed/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));
    expect(screen.getByRole("button", { name: /buy up/i })).not.toBeDisabled();

    // Switch to the LIVE account — the live balance in this environment is
    // not synchronously connected, so the machine stays on standby (the same
    // rule the backend `place` mutation enforces server-side).
    fireEvent.click(
      within(screen.getByRole("banner")).getByRole("button", { name: /^live$/i }),
    );
    expect(
      await screen.findByText(
        /live feed needs this broker account's real-time balance synchronously connected/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /buy up/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /sell down/i })).toBeDisabled();
    expect(placeCalls).toHaveLength(0);
  });

  it("deposit and withdraw anchors open the selected broker's funding cabinet", () => {
    render(<Dashboard />);

    const deposit = screen.getByTitle(
      "Deposit on POCKET OPTION (pocketoption.com)",
    );
    expect(deposit).toHaveAttribute(
      "href",
      "https://pocketoption.com/en/cabinet",
    );
    expect(deposit).toHaveAttribute("target", "_blank");
    expect(deposit).toHaveAttribute("rel", "noopener noreferrer");

    const withdraw = screen.getByTitle(
      "Withdraw from POCKET OPTION (pocketoption.com)",
    );
    expect(withdraw).toHaveAttribute(
      "href",
      "https://pocketoption.com/en/cabinet/withdrawal",
    );
    expect(withdraw).toHaveAttribute("target", "_blank");

    // Funding block is scoped to the active broker.
    expect(
      screen.getByText(/Funding · POCKET OPTION/),
    ).toBeInTheDocument();
  });

  it("renders only the balance card of the active feed mode", () => {
    // The default feed is SIMULATED → the demo card only; the live card is
    // not mounted at all (no fake live balance beside a simulated feed).
    render(<Dashboard />);
    expect(screen.getAllByText(/^Demo$/i).length).toBeGreaterThan(0);
    // The strip speaks for the active feed only.
    expect(screen.getByText(/simulated· sync active balance/i)).toBeInTheDocument();
    // SIMULATED feed → the demo card is the active one and defaults to 50000.
    expect(screen.getByText(/trading this demo account/)).toBeInTheDocument();
    expect(screen.getAllByText("$50,000.00").length).toBeGreaterThan(0);
  });

  it("the S shortcut opens the pre-filled balance sync editor on the full dashboard", () => {
    render(<Dashboard />);

    // No editor open yet.
    expect(
      screen.queryByPlaceholderText("Broker balance"),
    ).not.toBeInTheDocument();

    // Active account is demo by default — pressing S opens its sync editor
    // pre-filled with the last known balance.
    fireEvent.keyDown(window, { key: "s" });
    expect(screen.getByPlaceholderText("Broker balance")).toHaveValue(50000);
  });

  it("the balance bridge panel surfaces the automated no-API sync route", () => {
    render(<Dashboard />);

    // Collapsed by default — expand it via its header.
    fireEvent.click(
      screen.getByRole("button", { name: /auto-sync · balance bridge/i }),
    );

    // No token in this environment → honest UNPAIRED pairing state.
    expect(screen.getByText("UNPAIRED")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /generate token/i }),
    ).toBeInTheDocument();

    // The /balance-sync endpoint is derived from the deployment URL and
    // surfaced for web/mobile clients (appears in the endpoint row + curl).
    expect(
      screen.getAllByText(/\/balance-sync/).length,
    ).toBeGreaterThan(0);

    // The verify-the-route-live push stays disabled until a token exists.
    expect(
      screen.getByRole("button", { name: /push to ledger now/i }),
    ).toBeDisabled();
  });

  it("the confidence consensus guide offers the five selectable gates", () => {
    render(<Dashboard />);
    startMachine();

    // All five guide levels are selectable (>=70 … >=90).
    for (const level of [70, 75, 80, 85, 90]) {
      expect(
        screen.getByRole("button", { name: `≥${level}%` }),
      ).toBeInTheDocument();
    }

    // The guide gates executions in the default (auto) mode too.
    expect(
      screen.getByText(/auto-executes gold otc .*consensus ≥ 90%/i),
    ).toBeInTheDocument();
  });

  it("selecting a lower guide level re-gates both execution modes", () => {
    render(<Dashboard />);
    startMachine();

    // Switch to manual mode → the machine still gates on the guide.
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));
    fireEvent.click(screen.getByRole("button", { name: "≥75%" }));

    expect(
      screen.getByText(
        /physically clicks buy\/sell one at a time when consensus ≥ 75%/i,
      ),
    ).toBeInTheDocument();
  });

  it("manual mode executes via physical clicks, auto mode via non-physical", () => {
    render(<Dashboard />);
    startMachine();

    // Auto is the default mode → non-physical programmatic execution.
    expect(
      screen.getByText(/auto-executes gold otc .*non-physical clicks/i),
    ).toBeInTheDocument();

    // Manual mode → automated physical clicks on the BUY/SELL buttons.
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));
    expect(
      screen.getByText(
        /physically clicks buy\/sell one at a time when consensus/i,
      ),
    ).toBeInTheDocument();
  });

  it("manual mode BUY/SELL are physically clickable, land on place(), one at a time", async () => {
    render(<Dashboard />);

    // In manual mode the real buttons are enabled (the machine's physical
    // clicks and the user's taps share this exact path).
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));
    const buy = screen.getByRole("button", { name: /buy up/i });
    const sell = screen.getByRole("button", { name: /sell down/i });
    expect(buy).not.toBeDisabled();
    expect(sell).not.toBeDisabled();

    // A physical click on BUY dispatches the genuine onClick → place("BUY").
    fireEvent.click(buy);
    expect(placeCalls).toHaveLength(1);
    expect(placeCalls[0].direction).toBe("BUY");
    expect(placeCalls[0].accountId).toBe("demo-acc");

    // While that trade is in flight (place() is gated), the buttons disable —
    // a second physical click cannot double-execute (one trade at a time).
    expect(screen.getByRole("button", { name: /buy up/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /sell down/i }));
    expect(placeCalls).toHaveLength(1);

    // Release the gate → the trade opens; only now can SELL fire.
    placeGate.release({ tradeId: "t-1" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /sell down/i })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /sell down/i }));
    expect(placeCalls).toHaveLength(2);
    expect(placeCalls[1].direction).toBe("SELL");
  });

  it("holds a manual entry the quintet panel conclusively opposes", () => {
    // The panel reads BUY conclusively → a manual SELL is stopped BEFORE
    // place() with the reason surfaced, while the aligned BUY goes through.
    quintetStub.direction = "BUY";
    vi.mocked(toast.error).mockClear();
    try {
      render(<Dashboard />);
      fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));

      fireEvent.click(screen.getByRole("button", { name: /sell down/i }));
      expect(placeCalls).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/Quintet guard — SELL held/i),
      );

      fireEvent.click(screen.getByRole("button", { name: /buy up/i }));
      expect(placeCalls).toHaveLength(1);
      expect(placeCalls[0].direction).toBe("BUY");
    } finally {
      quintetStub.direction = null;
    }
  });

  it("auto mode keeps BUY/SELL disabled — execution is non-physical", () => {
    render(<Dashboard />);

    // Auto is the default mode; the machine owns execution so the physical
    // buttons stay disabled — no DOM click can fire a trade.
    const buy = screen.getByRole("button", { name: /buy up/i });
    const sell = screen.getByRole("button", { name: /sell down/i });
    expect(buy).toBeDisabled();
    expect(sell).toBeDisabled();

    fireEvent.click(buy);
    fireEvent.click(sell);
    expect(placeCalls).toHaveLength(0);
  });

  it("the execution pipeline stepper renders all five stages with a live status", () => {
    render(<Dashboard />);

    // The machine controls embed the visual pipeline: scan → guide →
    // mechanism → execute → settle.
    for (const id of ["scan", "guide", "mechanism", "execute", "settle"]) {
      expect(screen.getByTestId(`pipeline-step-${id}`)).toBeInTheDocument();
    }

    // The status line beneath the stepper always reports where the machine is.
    expect(screen.getByTestId("pipeline-status")).toBeInTheDocument();
  });

  it("pipeline mechanism flips between physical and non-physical with the mode", () => {
    render(<Dashboard />);

    // Auto (default) → non-physical clicks.
    expect(screen.getByText("non-physical clicks")).toBeInTheDocument();

    // Manual → physical clicks on BUY/SELL.
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));
    expect(screen.getByText("physical clicks")).toBeInTheDocument();
  });

  it("remembers each broker's confidence gate across broker switches", async () => {
    render(<Dashboard />);
    startMachine();

    // Switch to manual for a stable, mode-agnostic machine copy of the gate.
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));

    // Default broker (POCKET OPTION) starts at the default guide (90).
    expect(screen.getByText(/consensus ≥ 90%/i)).toBeInTheDocument();

    // Give POCKET OPTION its own gate: 75.
    fireEvent.click(screen.getByRole("button", { name: "≥75%" }));
    expect(screen.getByText(/consensus ≥ 75%/i)).toBeInTheDocument();

    // Switch to QUOTEX — a fresh broker with no memory falls back to 90.
    await openBrokerMenu("POCKET OPTION");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /quotex/i }),
    );
    expect(await screen.findByText(/consensus ≥ 90%/i)).toBeInTheDocument();

    // Give QUOTEX its own gate: 80.
    fireEvent.click(screen.getByRole("button", { name: "≥80%" }));
    expect(screen.getByText(/consensus ≥ 80%/i)).toBeInTheDocument();

    // Back to POCKET OPTION — its remembered 75 is restored.
    await openBrokerMenu("QUOTEX");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /pocket option/i }),
    );
    expect(await screen.findByText(/consensus ≥ 75%/i)).toBeInTheDocument();
  });

  it("remembers the confidence gate per timeframe within a broker", async () => {
    render(<Dashboard />);
    startMachine();

    // Manual mode for a stable machine copy of the gate.
    fireEvent.click(screen.getByRole("button", { name: /^manual$/i }));

    // Default timeframe (30S) starts at the default gate (90).
    expect(screen.getByText(/consensus ≥ 90%/i)).toBeInTheDocument();

    // Give the 30S context its own gate: 75.
    fireEvent.click(screen.getByRole("button", { name: "≥75%" }));
    expect(screen.getByText(/consensus ≥ 75%/i)).toBeInTheDocument();

    // Switch to 1M — no per-context entry yet, falls back to the broker
    // default (which the 75 write also refreshed).
    fireEvent.click(screen.getByRole("button", { name: "1M" }));
    expect(await screen.findByText(/consensus ≥ 75%/i)).toBeInTheDocument();

    // Give the 1M context its own gate: 80.
    fireEvent.click(screen.getByRole("button", { name: "≥80%" }));
    expect(screen.getByText(/consensus ≥ 80%/i)).toBeInTheDocument();

    // Back to 30S — its remembered 75 is restored, not the 1M 80.
    fireEvent.click(screen.getByRole("button", { name: "30S" }));
    expect(await screen.findByText(/consensus ≥ 75%/i)).toBeInTheDocument();

    // And back to 1M — its remembered 80 is restored again.
    fireEvent.click(screen.getByRole("button", { name: "1M" }));
    expect(await screen.findByText(/consensus ≥ 80%/i)).toBeInTheDocument();
  });

  it("embeds the pipeline playback and guide memory panels on the dashboard", () => {
    render(<Dashboard />);

    // Execution pipeline session playback — empty state with no settled trades
    // in the mocked environment.
    expect(
      screen.getByText("Execution pipeline · session playback"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No settled trades yet — replay starts/),
    ).toBeInTheDocument();

    // Confidence guide memory matrix — every broker × timeframe cell renders
    // as a draggable slider (scoped to its cell testid, as sliders carry no
    // accessible name).
    expect(screen.getByText("Confidence guide memory")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("guide-cell-pocketoption-30s")).getByRole(
        "slider",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("guide-cell-quotex-1m")).getByRole("slider"),
    ).toBeInTheDocument();
  });
});
