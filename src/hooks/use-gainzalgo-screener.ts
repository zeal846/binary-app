import { useCallback, useEffect, useRef, useState } from "react";
import {
  GAINZ_SYMBOLS,
  fetchGainzHistory,
  type GainzBar,
} from "@/lib/gainzalgo";
import {
  computeGainzIndicators,
} from "@/lib/gainzalgo-indicators";
import { resolveGainzStrategy } from "@/lib/gainzalgo-plugins";
import {
  gainzScreenerAssetClass,
  gainzScreenerTimeframe,
  gainzScreenerWindow,
  sortGainzScreenerRows,
  buildGainzScreenerRow,
  type GainzScreenerParams,
  type GainzScreenerRow,
} from "@/lib/gainzalgo-screener";

export interface GainzScreenerState {
  rows: GainzScreenerRow[];
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  progress: { done: number; total: number };
  refresh: () => void;
}

const CONCURRENCY = 4;
const CACHE_TTL_MS = 60_000;

interface CacheEntry {
  bars: GainzBar[];
  ts: number;
  countback: number;
}

export function useGainzScreener(params: GainzScreenerParams): GainzScreenerState {
  const [rows, setRows] = useState<GainzScreenerRow[]>([]);
  const [status, setStatus] = useState<GainzScreenerState["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const abortRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());
  const paramsRef = useRef(params);
  useEffect(() => {
    paramsRef.current = params;
  }, [params]);

  const run = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus("loading");
    setError(null);

    const p = paramsRef.current;
    const win = gainzScreenerWindow(p.window);
    const tiers =
      p.tiers.length > 0 ? p.tiers : []; // empty means "none selected"
    const timeframes =
      p.timeframes.length > 0 ? p.timeframes : [];
    const assetClasses =
      p.assetClasses.length === 0 || p.assetClasses.includes("all")
        ? null
        : p.assetClasses;

    const symbols = GAINZ_SYMBOLS.filter((s) => {
      if (assetClasses) {
        const cls = gainzScreenerAssetClass(s);
        if (!assetClasses.includes(cls)) return false;
      }
      return true;
    });

    const combos: { symbol: (typeof GAINZ_SYMBOLS)[number]; tf: string }[] = [];
    for (const sym of symbols) {
      for (const tf of timeframes) {
        combos.push({ symbol: sym, tf });
      }
    }

    setProgress({ done: 0, total: combos.length });
    const allRows: GainzScreenerRow[] = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < combos.length && !controller.signal.aborted) {
        const idx = cursor++;
        const { symbol, tf } = combos[idx];
        const tfMeta = gainzScreenerTimeframe(tf);
        try {
          const countback = Math.min(
            1000,
            Math.ceil(win.seconds / tfMeta.seconds) + 50,
          );
          const cacheKey = `${symbol.symbol}:${tfMeta.resolution}`;
          const cached = cacheRef.current.get(cacheKey);
          let bars: GainzBar[];
          if (
            cached &&
            Date.now() - cached.ts < CACHE_TTL_MS &&
            cached.countback >= countback
          ) {
            bars = cached.bars;
          } else {
            bars = await fetchGainzHistory({
              symbol: symbol.symbol,
              resolution: tfMeta.resolution,
              countback,
              to: Math.floor(Date.now() / 1000),
              signal: controller.signal,
            });
            cacheRef.current.set(cacheKey, {
              bars,
              ts: Date.now(),
              countback,
            });
          }

          const cutoff = Math.floor(Date.now() / 1000) - win.seconds;
          const last = bars.length > 0 ? bars[bars.length - 1] : null;
          if (last) {
            for (const tierId of tiers) {
              const strategy = resolveGainzStrategy(tierId);
              if (!strategy) continue;
              const { signals } = computeGainzIndicators(bars, strategy);
              for (const sig of signals) {
                if (sig.time < cutoff) continue;
                if (p.direction !== "both" && sig.direction !== p.direction)
                  continue;
                allRows.push(
                  buildGainzScreenerRow({
                    symbol,
                    timeframe: tf as GainzScreenerRow["timeframe"],
                    tierId,
                    tierName: strategy.name,
                    signal: sig,
                    lastClose: last.close,
                  }),
                );
              }
            }
          }
        } catch (e) {
          if ((e as { name?: string } | null)?.name === "AbortError") {
            return;
          }
          // Per-combo failures are non-fatal; the screener shows what it got.
        } finally {
          setProgress((prev) => ({ ...prev, done: prev.done + 1 }));
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(CONCURRENCY, Math.max(1, combos.length)) },
      () => worker(),
    );
    await Promise.all(workers);

    if (controller.signal.aborted) return;

    // Apply search filter.
    const q = p.query.trim().toLowerCase();
    const filtered = q
      ? allRows.filter(
          (r) =>
            r.symbol.toLowerCase().includes(q) ||
            r.label.toLowerCase().includes(q),
        )
      : allRows;

    setRows(sortGainzScreenerRows(filtered, p.sort).slice(0, 200));
    setStatus("ready");
  }, []);

  // Debounce param changes slightly to avoid hammering the feed.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      void run();
    }, 400);
    return () => {
      window.clearTimeout(handle);
      abortRef.current?.abort();
    };
  }, [params, run]);

  const refresh = useCallback(() => {
    void run();
  }, [run]);

  return { rows, status, error, progress, refresh };
}