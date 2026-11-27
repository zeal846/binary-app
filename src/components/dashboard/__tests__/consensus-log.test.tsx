// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentsCard, ConsensusCard } from "@/components/dashboard/ConsensusCards";
import { SignalLogCard } from "@/components/dashboard/SignalLogCard";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

/** Minimal terminal shape that renders both cards without crashing. */
function stubTerminal(over: Partial<TradingTerminal> = {}): TradingTerminal {
  return {
    signal: null,
    maxDissent: 40,
    changeMaxDissent: vi.fn(),
    signalLog: [],
    guardLog: [],
    threshold: 90,
    liveEnabled: false,
    toggleLiveBrain: vi.fn(),
    gateway: "auto",
    setGateway: vi.fn(),
    liveMeta: null,
    ...over,
  } as unknown as TradingTerminal;
}

// The generated Convex api is a single proxy that resolves any path, so mock
// it with a path-keyed proxy and have useQuery return undefined for all of them.
const api = vi.hoisted(() => {
  const proxies = new Map<string, object>();
  const get = (path: string) => (_t: unknown, key: string) => {
    const child = path ? `${path}.${key}` : key;
    if (!proxies.has(child)) {
      proxies.set(child, new Proxy({}, { get: get(child) }));
    }
    return proxies.get(child)!;
  };
  return new Proxy({}, { get: get("") });
});

vi.mock("convex/react", () => ({
  useQuery: () => undefined,
}));

vi.mock("@/convex/_generated/api", () => ({
  api,
  internal: api,
  components: {},
}));

describe("ConsensusCard volatility regime", () => {
  afterEach(cleanup);

  it("flags a volatile regime and shows the tightened adaptive cap", () => {
    render(
      <ConsensusCard
        t={stubTerminal({
          volatilityRatio: 1.6,
          effectiveMaxDissent: 33,
        })}
      />,
    );

    const badge = screen.getByTestId("volatility-regime");
    expect(badge.textContent).toContain("Volatile");
    expect(badge.textContent).toContain("cap 33%");
  });

  it("flags a calm regime when volatility is low", () => {
    render(
      <ConsensusCard
        t={stubTerminal({ volatilityRatio: 0.6, effectiveMaxDissent: 46 })}
      />,
    );

    expect(screen.getByTestId("volatility-regime").textContent).toContain("Calm");
  });

  it("verdicts split boards against the effective (adaptive) cap", () => {
    render(
      <ConsensusCard
        t={stubTerminal({
          volatilityRatio: 1.6,
          effectiveMaxDissent: 25,
          signal: {
            direction: "BUY",
            consensus: 92,
            dissent: 30,
            agents: [],
          },
        })}
      />,
    );

    // 30% dissent > the 25% effective cap → the machine holds, even though
    // the base cap is 40%.
    expect(
      screen.getByText(/30% dissent — above the 25% cap/),
    ).toBeInTheDocument();
  });
});

describe("AgentsCard dissent readout", () => {
  afterEach(cleanup);

  it("tags agents that vote against the signal direction as dissent", () => {
    render(
      <AgentsCard
        t={stubTerminal({
          signal: {
            direction: "BUY",
            consensus: 74,
            dissent: 30,
            agents: [
              { name: "CLAUDE", vote: "BUY", confidence: 90 },
              { name: "DEEPSEEK", vote: "SELL", confidence: 85 },
              { name: "CHATGPT", vote: "HOLD", confidence: 40 },
            ],
          },
        })}
      />,
    );

    // The card header shows the aggregate dissent %.
    expect(screen.getByText("30% dissent")).toBeInTheDocument();
    // The SELL vote opposes the BUY signal → dissent tag.
    const deepSeekCard = screen.getByText("DEEPSEEK").closest("div")?.parentElement
      ?.parentElement as HTMLElement;
    expect(within(deepSeekCard).getByText("dissent")).toBeInTheDocument();
    // The BUY vote agrees → no dissent tag.
    const claudeCard = screen.getByText("CLAUDE").closest("div")?.parentElement
      ?.parentElement as HTMLElement;
    expect(within(claudeCard).queryByText("dissent")).not.toBeInTheDocument();
    // HOLD votes are not dissent either.
    const gptCard = screen.getByText("CHATGPT").closest("div")?.parentElement
      ?.parentElement as HTMLElement;
    expect(within(gptCard).queryByText("dissent")).not.toBeInTheDocument();
  });

  it("shows no dissent tags when the board holds", () => {
    render(
      <AgentsCard
        t={stubTerminal({
          signal: {
            direction: "HOLD",
            consensus: 25,
            dissent: 0,
            agents: [
              { name: "CLAUDE", vote: "HOLD", confidence: 30 },
              { name: "DEEPSEEK", vote: "HOLD", confidence: 30 },
            ],
          },
        })}
      />,
    );

    expect(screen.queryByText("dissent")).not.toBeInTheDocument();
    expect(screen.getByText("live votes")).toBeInTheDocument();
  });
});

describe("SignalLogCard dissent-hold events", () => {
  afterEach(cleanup);

  it("shows a DISSENT HOLD badge when the gate cleared but dissent held", () => {
    render(
      <SignalLogCard
        t={stubTerminal({
          signalLog: [
            {
              at: Date.now(),
              source: "heuristic",
              direction: "BUY",
              consensus: 92,
              threshold: 90,
              passed: true,
              dissent: 55,
              dissentHeld: true,
              agents: [{ name: "CLAUDE", vote: "BUY", confidence: 92 }],
            },
          ],
        })}
      />,
    );

    expect(screen.getByText(/DISSENT HOLD · 55% opposes/)).toBeInTheDocument();
    // The "gate cleared" phrasing is replaced by the hold badge.
    expect(screen.queryByText("Gate cleared → trade")).not.toBeInTheDocument();
  });

  it("lists a dissent-guard hold in the Guard tab with the opposition readout", () => {
    render(
      <SignalLogCard
        t={stubTerminal({
          guardLog: [
            {
              at: Date.now(),
              direction: "BUY",
              consensus: 92,
              payout: 85,
              minPayout: 80,
              reason: "dissent",
              dissent: 55,
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Guard · 1/ }));
    expect(screen.getByText("Held by dissent guard")).toBeInTheDocument();
    expect(screen.getByText("55% of the board opposes")).toBeInTheDocument();
  });

  it("lists a spike-guard hold in the Guard tab with the volatility readout", () => {
    render(
      <SignalLogCard
        t={stubTerminal({
          guardLog: [
            {
              at: Date.now(),
              direction: "BUY",
              consensus: 92,
              payout: 85,
              minPayout: 80,
              reason: "spike",
              dissent: 10,
              volatility: 1.6,
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Guard · 1/ }));
    expect(screen.getByText("Volatility spike hold")).toBeInTheDocument();
    expect(screen.getByText("vol 1.60× above guard")).toBeInTheDocument();
  });

  it("keeps payout-guard rows labeled by the payout guard", () => {
    render(
      <SignalLogCard
        t={stubTerminal({
          guardLog: [
            {
              at: Date.now(),
              direction: "SELL",
              consensus: 90,
              payout: 78,
              minPayout: 85,
              reason: "payout",
              dissent: 12,
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Guard · 1/ }));
    expect(screen.getByText("Blocked by payout guard")).toBeInTheDocument();
    expect(screen.queryByText("Held by dissent guard")).not.toBeInTheDocument();
  });

  it("keeps the normal verdict for gate-cleared entries without dissent holds", () => {
    render(
      <SignalLogCard
        t={stubTerminal({
          signalLog: [
            {
              at: Date.now(),
              source: "live",
              direction: "SELL",
              consensus: 95,
              threshold: 90,
              passed: true,
              dissent: 5,
              agents: [{ name: "CLAUDE", vote: "SELL", confidence: 95 }],
            },
          ],
        })}
      />,
    );

    expect(screen.getByText("Gate cleared → trade")).toBeInTheDocument();
    expect(screen.queryByText(/DISSENT HOLD/)).not.toBeInTheDocument();
  });
});
