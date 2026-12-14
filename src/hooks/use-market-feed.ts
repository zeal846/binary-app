import type { TimeframeId } from "@/convex/lib/constants";
import { getPairConfig } from "@/convex/lib/constants";
import type { SettingsPatch, FeedMode } from "@/hooks/terminal-types";
import { LiveFeed, SimulatedMarket } from "@/lib/market";
import type { Candle, MarketFeed } from "@/lib/market";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export interface LiveFeedStatus {
  ok: boolean;
  error?: string;
  price?: number;
  at?: number;
  source?: string;
  /** Pair the quote belongs to — the panel shows what was streamed. */
  pair?: string;
}

interface LivePriceResponse {
  ok: boolean;
  price?: number;
  source?: string;
  error?: string;
  pair?: string;
}

/** Feed refs owned by the parent terminal hook (rules: refs stay local). */
interface MarketFeedRefs {
  marketRef: { current: MarketFeed | null };
  liveFeedRef: { current: LiveFeed | null };
  feedLastPollRef: { current: number };
  feedModeRef: { current: FeedMode };
  prevConnStatusRef: { current: Record<string, string> };
}

interface MarketFeedHookProps extends MarketFeedRefs {
  /** Selected broker id — flips to the live feed when it connects. */
  broker: string;
  /** Broker catalog (status per broker) to detect connect transitions. */
  connections: { id: string; status: string }[];
  /**
   * True when the selected broker's DEMO account is synchronously matched
   * (connected + syncedAt set). A broker connect then engages the real-time
   * DEMO feed instead of the offline simulated one.
   */
  demoSynced: boolean;
  /** Active timeframe id used to seed the simulated market. */
  timeframeId: TimeframeId;
  /** Active pair — the simulated feed quotes it at its own price and ATR. */
  pair: string;
  /** Persist a settings patch (feed mode changes). */
  persist: (patch: SettingsPatch) => void;
  /** Live price action from the backend — takes the active pair. */
  livePrice: (pair: string) => Promise<LivePriceResponse>;
}

/**
 * Market-feed subsystem of the trading terminal:
 * - owns the candle history + simulated/demo/live feed state
 * - switches feeds, polls the real gold price, and auto-engages the real-time
 *   feed (demo or live) when the selected broker connects with a matched
 *   balance
 */
export function useMarketFeed({
  broker,
  connections,
  pair,
  demoSynced,
  timeframeId,
  persist,
  livePrice,
  marketRef,
  liveFeedRef,
  feedLastPollRef,
  feedModeRef,
  prevConnStatusRef,
}: MarketFeedHookProps) {
  const [feedMode, setFeedModeState] = useState<FeedMode>("simulated");
  const [liveFeedStatus, setLiveFeedStatus] = useState<LiveFeedStatus | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);

  useEffect(() => {
    feedModeRef.current = feedMode;
  }, [feedMode, feedModeRef]);

  // Pulls the real price of the ACTIVE pair from the backend and feeds it into
  // the LiveFeed; the chart updates in near real time while in live mode.
  const pollLivePrice = useCallback(async () => {
    const nowT = Date.now();
    if (nowT - feedLastPollRef.current < 1200) return;
    feedLastPollRef.current = nowT;
    const feed = liveFeedRef.current;
    if (!feed) return;
    const quotedPair = feed.pair;
    try {
      const res = await livePrice(quotedPair);
      if (res.ok && typeof res.price === "number" && res.price > 0) {
        feed.applyTick(res.price, nowT);
        setLiveFeedStatus({
          ok: true,
          price: res.price,
          at: nowT,
          source: res.source,
          pair: res.pair ?? quotedPair,
        });
        setCandles(feed.history.slice());
      } else {
        setLiveFeedStatus({
          ok: false,
          error: res.ok ? "No price returned." : (res.error ?? "Feed unavailable."),
          at: nowT,
          pair: res.pair ?? quotedPair,
        });
      }
    } catch (e) {
      setLiveFeedStatus({
        ok: false,
        error: e instanceof Error ? e.message : "Feed unavailable.",
        at: Date.now(),
        pair: quotedPair,
      });
    }
  }, [livePrice, feedLastPollRef, liveFeedRef]);

  // Switches between the offline simulated feed and the real gold feed.
  // "demo" and "live" BOTH stream the real XAU/USD price — the only
  // difference is the account mode the feed is attached to (matched demo
  // balance vs matched live balance).
  const setFeedMode = useCallback(
    (m: FeedMode) => {
      if (m === feedModeRef.current) return;
      setFeedModeState(m);
      persist({ feedMode: m });
      toast(
        m === "live"
          ? "Live feed engaged — streaming real gold prices."
          : m === "demo"
            ? "Demo feed engaged — streaming real gold prices on the matched demo account."
            : "Simulated feed engaged — offline deterministic market.",
      );
    },
    [persist, feedModeRef],
  );

  // Builds the active market feed whenever the feed mode changes, keeping the
  // candle history continuous across the switch so the chart never blanks.
  // DEMO is real-time too: a matched demo account streams the same genuine
  // gold prices as LIVE — only the badge + gate differ.
  const realTime = feedMode === "live" || feedMode === "demo";
  useEffect(() => {
    if (realTime) {
      if (!liveFeedRef.current) {
        const current = marketRef.current;
        const live = new LiveFeed(
          current?.price ?? getPairConfig(pair).basePrice,
          pair,
        );
        live.history = current ? current.history.slice() : [];
        if (live.history.length < 30) live.seedHistory(64);
        liveFeedRef.current = live;
      }
      marketRef.current = liveFeedRef.current;
      setCandles(liveFeedRef.current.history.slice());
      void pollLivePrice();
    } else {
      const current = marketRef.current;
      // Keep the existing simulated feed (e.g. first mount) untouched.
      if (!(current instanceof SimulatedMarket)) {
        const live = liveFeedRef.current;
        const sim = new SimulatedMarket(
          Math.floor(Math.random() * 1e9),
          timeframeId,
          pair,
        );
        if (live) {
          sim.price = live.price;
          sim.history = live.history.slice();
        } else if (current) {
          sim.price = current.price;
          sim.history = current.history.slice();
        }
        marketRef.current = sim;
        setCandles(sim.history.slice());
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedMode]);

  // Live feed poller — refreshes the real price of the active pair every 2s
  // while engaged (both the DEMO and LIVE feeds stream the same real quote).
  useEffect(() => {
    if (!realTime) return;
    const id = window.setInterval(() => void pollLivePrice(), 2000);
    return () => window.clearInterval(id);
  }, [realTime, pollLivePrice]);

  // Pair change while a real-time feed is engaged: the feed must quote the new
  // pair at its own price and decimals, and must not carry the old pair's
  // candles into the band guard or the chart.
  useEffect(() => {
    if (!realTime) return;
    const live = liveFeedRef.current;
    if (!live || live.pair === pair) return;
    const next = new LiveFeed(getPairConfig(pair).basePrice, pair);
    next.seedHistory(64);
    liveFeedRef.current = next;
    marketRef.current = next;
    setCandles(next.history.slice());
    void pollLivePrice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair, realTime]);

  // Auto feed on connect — when the selected broker flips to connected (e.g.
  // the connect dialog completes), engage the real-time gold feed. The SIMULATED
  // feed is only ever replaced once the demo balance is actually synchronously
  // matched (demoSynced) — otherwise the offline feed honestly stays put until
  // the terminal's auto-resolve effect sees the sync land.
  useEffect(() => {
    for (const c of connections) {
      const prev = prevConnStatusRef.current[c.id];
      if (
        c.status === "connected" &&
        prev &&
        prev !== "connected" &&
        c.id === broker
      ) {
        if (feedModeRef.current === "simulated" && demoSynced) {
          setFeedMode("demo");
        }
      }
      prevConnStatusRef.current[c.id] = c.status;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections, broker, demoSynced]);

  return {
    candles,
    setCandles,
    feedMode,
    setFeedMode,
    setFeedModeState,
    liveFeedStatus,
    pollLivePrice,
  };
}
