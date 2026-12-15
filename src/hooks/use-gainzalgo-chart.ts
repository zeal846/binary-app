import { useCallback, useEffect, useState } from "react";
import {
  fetchGainzHistory,
  gainzInterval,
  mergeGainzBars,
  type GainzBar,
  type GainzIntervalId,
} from "@/lib/gainzalgo";

export type GainzFeedStatus =
  | "loading"
  | "live"
  | "reconnecting"
  | "error"
  | "empty";

export interface GainzChartState {
  bars: GainzBar[];
  status: GainzFeedStatus;
  error: string | null;
  /** Local time of the last successful feed response. */
  lastSync: number | null;
  /** Reload the full series now. */
  refresh: () => void;
}

/** Bars loaded for the initial series. */
export const GAINZ_INITIAL_COUNTBACK = 320;
/** Live poll interval — refreshes the forming candle from the real feed. */
export const GAINZ_POLL_MS = 4000;
const GAINZ_RETRY_MS = 5000;

const NO_BARS: GainzBar[] = [];

interface FeedSnapshot {
  /** Request this snapshot belongs to (symbol + resolution + reload). */
  key: string;
  bars: GainzBar[];
  status: GainzFeedStatus;
  error: string | null;
  lastSync: number | null;
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}

function errorMessage(e: unknown): string {
  return e instanceof Error && e.message
    ? e.message
    : "The GainzAlgo feed is unavailable.";
}

/**
 * Load and keep live GainzAlgo candles for one market + timeframe.
 * Initial load pulls the recent history; a light poll (last 3 bars, live=1)
 * keeps the forming candle and new bars current without inventing data.
 * Polling pauses while the tab is hidden and retries automatically on error.
 */
export function useGainzChart(
  symbol: string,
  intervalId: GainzIntervalId,
): GainzChartState {
  const resolution = gainzInterval(intervalId).resolution;
  const [reloadToken, setReloadToken] = useState(0);
  const refresh = useCallback(() => setReloadToken((t) => t + 1), []);
  const requestKey = `${symbol}:${resolution}:${reloadToken}`;
  const [snapshot, setSnapshot] = useState<FeedSnapshot>(() => ({
    key: requestKey,
    bars: NO_BARS,
    status: "loading",
    error: null,
    lastSync: null,
  }));

  // A snapshot from an older request must never leak into the new request —
  // the new request starts as "loading" with no candles until its own first
  // real response lands.
  const current =
    snapshot.key === requestKey
      ? snapshot
      : {
          key: requestKey,
          bars: NO_BARS,
          status: "loading" as const,
          error: null,
          lastSync: null,
        };

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    let hasBars = false;

    const empty = (): FeedSnapshot => ({
      key: requestKey,
      bars: NO_BARS,
      status: "loading",
      error: null,
      lastSync: null,
    });

    function patch(next: Partial<Omit<FeedSnapshot, "key">>) {
      setSnapshot((prev) => ({ ...(prev.key === requestKey ? prev : empty()), ...next }));
    }

    function schedule(fn: () => void, ms: number) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!cancelled) fn();
      }, ms);
    }

    async function load() {
      if (cancelled) return;
      controller = new AbortController();
      try {
        const first = await fetchGainzHistory({
          symbol,
          resolution,
          countback: GAINZ_INITIAL_COUNTBACK,
          signal: controller.signal,
        });
        if (cancelled) return;
        hasBars = first.length > 0;
        patch({
          bars: first,
          status: hasBars ? "live" : "empty",
          error: null,
          lastSync: Date.now(),
        });
        schedule(poll, GAINZ_POLL_MS);
      } catch (e) {
        if (cancelled || isAbort(e)) return;
        patch({
          status: hasBars ? "reconnecting" : "error",
          error: errorMessage(e),
        });
        schedule(load, GAINZ_RETRY_MS);
      }
    }

    async function poll() {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) {
        schedule(poll, GAINZ_POLL_MS);
        return;
      }
      controller = new AbortController();
      try {
        const latest = await fetchGainzHistory({
          symbol,
          resolution,
          countback: 3,
          live: true,
          signal: controller.signal,
        });
        if (cancelled) return;
        if (latest.length > 0) hasBars = true;
        setSnapshot((prev) => {
          const base = prev.key === requestKey ? prev : empty();
          return {
            ...base,
            bars:
              latest.length > 0
                ? mergeGainzBars(base.bars, latest)
                : base.bars,
            status: hasBars ? "live" : "empty",
            error: null,
            lastSync: Date.now(),
          };
        });
        schedule(poll, GAINZ_POLL_MS);
      } catch (e) {
        if (cancelled || isAbort(e)) return;
        patch({
          status: hasBars ? "reconnecting" : "error",
          error: errorMessage(e),
        });
        schedule(load, GAINZ_RETRY_MS);
      }
    }

    function onVisibilityChange() {
      if (cancelled || (typeof document !== "undefined" && document.hidden)) {
        return;
      }
      schedule(() => {
        if (hasBars) void poll();
        else void load();
      }, 50);
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    void load();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [symbol, resolution, requestKey]);

  return {
    bars: current.bars,
    status: current.status,
    error: current.error,
    lastSync: current.lastSync,
    refresh,
  };
}
