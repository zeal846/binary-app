// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useMarketFeed } from "@/hooks/use-market-feed";
import { LiveFeed, SimulatedMarket } from "@/lib/market";
import type { MarketFeed } from "@/lib/market";

vi.mock("sonner", () => ({ toast: vi.fn() }));
import { toast } from "sonner";

type HookProps = Parameters<typeof useMarketFeed>[0];

/** Flushes microtasks + the one macrotask the async poll needs to settle. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup(overrides: Partial<HookProps> = {}) {
  const persist = vi.fn();
  const livePrice = vi.fn(
    async (_pair: string) =>
      ({ ok: true, price: 2400.5, source: "yahoo" }) as const,
  );
  const refs = {
    marketRef: { current: null as MarketFeed | null },
    liveFeedRef: { current: null as LiveFeed | null },
    feedLastPollRef: { current: 0 },
    feedModeRef: { current: "simulated" as const },
    prevConnStatusRef: { current: {} as Record<string, string> },
  };
  const props: HookProps = {
    // Truthy non-connected status — the auto-live effect requires a real
    // previous status ("" would be falsy and silently skip the transition).
    broker: "pocketoption",
    connections: [{ id: "pocketoption", status: "disconnected" }],
    // Demo balance not matched — the connect flip to DEMO only fires once the
    // selected broker's demo ledger is synchronously matched.
    demoSynced: false,
    timeframeId: "1m",
    pair: "Gold OTC",
    persist,
    livePrice,
    ...refs,
    ...overrides,
  };
  const hook = renderHook((p: HookProps) => useMarketFeed(p), {
    initialProps: props,
  });
  return { ...hook, persist, livePrice, refs, props };
}

describe("useMarketFeed", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("starts in simulated mode with a SimulatedMarket feed", () => {
    const { result, refs } = setup();
    expect(result.current.feedMode).toBe("simulated");
    expect(refs.marketRef.current).toBeInstanceOf(SimulatedMarket);
  });

  it("switching to live persists, toasts, builds the LiveFeed and polls the price", async () => {
    const { result, persist, livePrice, refs } = setup();
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    expect(persist).toHaveBeenCalledWith({ feedMode: "live" });
    expect(toast).toHaveBeenCalledWith(
      expect.stringContaining("Live feed engaged"),
    );
    expect(refs.liveFeedRef.current).toBeInstanceOf(LiveFeed);
    expect(refs.marketRef.current).toBe(refs.liveFeedRef.current);
    expect(result.current.feedMode).toBe("live");
    // The poll quotes the ACTIVE pair — not a gold price for every pair.
    expect(livePrice).toHaveBeenCalledWith("Gold OTC");
    expect(livePrice).toHaveBeenCalledTimes(1);
    expect(result.current.liveFeedStatus?.ok).toBe(true);
    expect(result.current.liveFeedStatus?.price).toBe(2400.5);
    expect(result.current.liveFeedStatus?.source).toBe("yahoo");
    // LiveFeed was seeded with a full window when it was first built.
    expect(result.current.candles.length).toBeGreaterThanOrEqual(64);
  });

  it("throttles a second rapid live poll within the 1200ms window", async () => {
    const { result, livePrice } = setup();
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    expect(livePrice).toHaveBeenCalledTimes(1);
    await act(async () => {
      result.current.setFeedMode("simulated");
      await flush();
    });
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    // The second live entry reuses the existing feed and the poll is throttled.
    expect(livePrice).toHaveBeenCalledTimes(1);
  });

  it("re-engages the SimulatedMarket when toggling back, keeping the candle window", async () => {
    const { result, refs } = setup();
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    const liveCandles = result.current.candles.length;
    await act(async () => {
      result.current.setFeedMode("simulated");
      await flush();
    });
    expect(refs.marketRef.current).toBeInstanceOf(SimulatedMarket);
    expect(result.current.feedMode).toBe("simulated");
    // The simulated feed inherits the live window so the chart never blanks.
    expect(result.current.candles.length).toBe(liveCandles);
  });

  it("keeps the SIMULATED feed when the broker connects before the demo balance is matched", async () => {
    const { result, rerender, persist, props } = setup();
    await act(async () => {
      await flush();
    });
    expect(result.current.feedMode).toBe("simulated");
    await act(async () => {
      rerender({
        ...props,
        connections: [{ id: "pocketoption", status: "connected" }],
      });
      await flush();
    });
    // Honest: SIMULATED stays until the demo balance is synchronously matched
    // — a connected-but-unmatched broker never fakes a real feed.
    expect(result.current.feedMode).toBe("simulated");
    expect(persist).not.toHaveBeenCalled();
  });

  it("auto-engages the DEMO feed when the selected broker connects AND the demo balance is matched", async () => {
    const { result, rerender, persist, props } = setup({ demoSynced: true });
    await act(async () => {
      await flush();
    });
    expect(result.current.feedMode).toBe("simulated");
    await act(async () => {
      rerender({
        ...props,
        connections: [{ id: "pocketoption", status: "connected" }],
      });
      await flush();
    });
    expect(result.current.feedMode).toBe("demo");
    expect(persist).toHaveBeenCalledWith({ feedMode: "demo" });
    expect(result.current.liveFeedStatus?.ok).toBe(true);
  });

  it("streams the real gold feed in demo mode exactly like live mode", async () => {
    const { result, persist, livePrice, refs } = setup();
    await act(async () => {
      result.current.setFeedMode("demo");
      await flush();
    });
    expect(persist).toHaveBeenCalledWith({ feedMode: "demo" });
    expect(toast).toHaveBeenCalledWith(
      expect.stringContaining("Demo feed engaged"),
    );
    expect(refs.liveFeedRef.current).toBeInstanceOf(LiveFeed);
    expect(refs.marketRef.current).toBe(refs.liveFeedRef.current);
    expect(result.current.feedMode).toBe("demo");
    expect(livePrice).toHaveBeenCalledTimes(1);
    expect(result.current.liveFeedStatus?.ok).toBe(true);
    expect(result.current.liveFeedStatus?.price).toBe(2400.5);
  });

  it("records the error state when the live poll fails", async () => {
    const livePrice = vi.fn().mockRejectedValue(new Error("network down"));
    const { result } = setup({ livePrice });
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    expect(result.current.liveFeedStatus?.ok).toBe(false);
    expect(result.current.liveFeedStatus?.error).toBe("network down");
  });

  it("quotes an FX pair with its own decimals and symbol hand-off", async () => {
    const livePrice = vi.fn(
      async (_pair: string) =>
        ({ ok: true, price: 1.08502, source: "yahoo", pair: "EUR/USD OTC" }) as const,
    );
    const { result, refs } = setup({ pair: "EUR/USD OTC", livePrice });
    await act(async () => {
      result.current.setFeedMode("live");
      await flush();
    });
    // The feed asks for the FX pair …
    expect(livePrice).toHaveBeenCalledWith("EUR/USD OTC");
    // … and keeps the 5-decimal quote instead of rounding it to 1.09.
    expect(refs.liveFeedRef.current?.price).toBe(1.08502);
    expect(result.current.liveFeedStatus?.pair).toBe("EUR/USD OTC");
    expect(result.current.liveFeedStatus?.price).toBe(1.08502);
  });

  it("no-ops setFeedMode when the mode is already active", async () => {
    const { result, persist } = setup();
    await act(async () => {
      result.current.setFeedMode("simulated");
      await flush();
    });
    expect(persist).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});
