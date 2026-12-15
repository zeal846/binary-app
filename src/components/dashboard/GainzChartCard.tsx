import { GainzCandleChart } from "@/components/trading/GainzCandleChart";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  useGainzChart,
  type GainzFeedStatus,
} from "@/hooks/use-gainzalgo-chart";
import {
  DEFAULT_GAINZ_SYMBOL,
  GAINZ_INTERVALS,
  GAINZ_SYMBOLS,
  formatGainzPrice,
  gainzInterval,
  gainzSymbol,
  gainzSymbolForPair,
  type GainzIntervalId,
} from "@/lib/gainzalgo";
import {
  computeGainzIndicators,
  describeGainzStrategy,
} from "@/lib/gainzalgo-indicators";
import { useGainzPlugins } from "@/hooks/use-gainzalgo-plugins";
import { resolveGainzStrategy } from "@/lib/gainzalgo-plugins";
import { setGainzAutoSignal } from "@/lib/gainzalgo-auto";
import {
  AlertTriangle,
  Loader2,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const STATUS_META: Record<
  GainzFeedStatus,
  { label: string; className: string; dot: string }
> = {
  loading: {
    label: "SYNCING",
    className: "border-sky-400/30 bg-sky-400/10 text-sky-300",
    dot: "bg-sky-400 animate-pulse",
  },
  live: {
    label: "LIVE DATA",
    className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
    dot: "bg-emerald-400 animate-pulse",
  },
  reconnecting: {
    label: "RECONNECTING",
    className: "border-amber-400/30 bg-amber-400/10 text-amber-300",
    dot: "bg-amber-400 animate-pulse",
  },
  error: {
    label: "FEED OFFLINE",
    className: "border-rose-400/30 bg-rose-400/10 text-rose-300",
    dot: "bg-rose-400",
  },
  empty: {
    label: "NO DATA",
    className: "border-amber-400/30 bg-amber-400/10 text-amber-300",
    dot: "bg-amber-400",
  },
};

const CHART_HEIGHT = "h-[320px] sm:h-[400px] lg:h-[460px]";

/**
 * GainzAlgo Charts — a dedicated full-width terminal panel backed by the real
 * GainzAlgo market feed (gainzalgo.com/charts). Timeframes 1m → 1h, live
 * candle polling, and the built-in buy/sell indicator plugins (GainzAlgo
 * Standard, Pro and V2 Essential / Proficient / Alpha) with TP/SL levels.
 */
export interface GainzChartFocus {
  symbol?: string;
  intervalId?: GainzIntervalId;
  strategyId?: string;
  token: number;
}

export function GainzChartCard({
  defaultPair,
  focus,
  autoTradeEnabled,
  onToggleAutoTrade,
}: {
  defaultPair?: string;
  focus?: GainzChartFocus | null;
  autoTradeEnabled?: boolean;
  onToggleAutoTrade?: () => void;
}) {
  const { plugins, install, uninstall } = useGainzPlugins();
  const [symbol, setSymbol] = useState<string>(() =>
    gainzSymbolForPair(defaultPair),
  );
  const [intervalId, setIntervalId] = useState<GainzIntervalId>("1m");
  const [strategyId, setStrategyId] = useState<string>("off");
  useEffect(() => {
    if (strategyId !== "off" && !plugins.some((p) => p.id === strategyId)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStrategyId("off");
    }
  }, [plugins, strategyId]);

  // Apply an external selection (e.g. from the screener) when its token changes.
  const lastTokenRef = useRef<number>(0);
  useEffect(() => {
    if (!focus || focus.token === lastTokenRef.current) return;
    lastTokenRef.current = focus.token;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (focus.symbol) setSymbol(focus.symbol);
    if (focus.intervalId) setIntervalId(focus.intervalId);
    if (focus.strategyId) setStrategyId(focus.strategyId);
  }, [focus]);

  const { bars, status, error, lastSync, refresh } = useGainzChart(
    symbol,
    intervalId,
  );
  const meta = gainzSymbol(symbol) ?? gainzSymbol(DEFAULT_GAINZ_SYMBOL) ?? GAINZ_SYMBOLS[0];
  const interval = gainzInterval(intervalId);
  const strategy = resolveGainzStrategy(strategyId);
  const indicator = useMemo(() => {
    const active = resolveGainzStrategy(strategyId);
    return active ? computeGainzIndicators(bars, active) : null;
  }, [bars, strategyId]);
  const signals = indicator?.signals ?? [];
  const lastSignal = signals.length > 0 ? signals[signals.length - 1] : null;
  // Confidence from RSI extremity rather than a fixed constant: the further
  // the RSI sits past the preset threshold, the stronger the read.
  const gainzConfidence = useMemo(() => {
    if (!strategy || !lastSignal || lastSignal.rsi == null) return 70;
    const rsi = lastSignal.rsi;
    if (lastSignal.direction === "buy") {
      const distance = strategy.rsiThreshold - rsi;
      return Math.round(Math.min(95, Math.max(55, 60 + distance * 1.5)));
    }
    const floor = 100 - strategy.rsiThreshold;
    const distance = rsi - floor;
    return Math.round(Math.min(95, Math.max(55, 60 + distance * 1.5)));
  }, [strategy, lastSignal]);
  // Publish the latest GainzAlgo buy/sell signal so the terminal's auto-trade
  // loop can adopt it when GainzAlgo auto-trade is enabled. Only real
  // signals from real candles are ever published.
  useEffect(() => {
    if (!strategy || !lastSignal || status === "error" || status === "empty") {
      setGainzAutoSignal(null);
      return;
    }
    setGainzAutoSignal({
      direction: lastSignal.direction === "buy" ? "BUY" : "SELL",
      confidence: gainzConfidence,
      time: lastSignal.time,
      price: lastSignal.price,
      rsi: lastSignal.rsi,
      takeProfit: lastSignal.takeProfit,
      stopLoss: lastSignal.stopLoss,
      strategyId: strategy.id,
    });
  }, [strategy, lastSignal, status, gainzConfidence]);
  // Clear any published signal when this chart unmounts so the terminal can
  // never trade on a stale holder after the panel is gone.
  useEffect(() => {
    return () => {
      setGainzAutoSignal(null);
    };
  }, []);
  const last = bars.length > 0 ? bars[bars.length - 1] : null;
  const prev = bars.length > 1 ? bars[bars.length - 2] : null;
  const change = last && prev ? last.close - prev.close : 0;
  const changePct =
    last && prev && prev.close !== 0 ? (change / prev.close) * 100 : 0;
  const up = change >= 0;
  const statusMeta = STATUS_META[status];

  return (
    <Card
      data-testid="gainzalgo-charts-card"
      className="overflow-hidden border-border/70 shadow-none"
    >
      <CardHeader className="flex flex-col gap-3 border-b border-border/60 pb-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
            <TrendingUp className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">GainzAlgo Charts</CardTitle>
              <Badge
                variant="secondary"
                className="border-transparent bg-muted text-[10px] font-bold"
              >
                1m – 1h
              </Badge>
              <Badge
                data-testid="gainz-feed-status"
                className={`text-[10px] font-bold ${statusMeta.className}`}
              >
                <span
                  className={`size-1.5 rounded-full ${statusMeta.dot}`}
                  aria-hidden="true"
                />
                {statusMeta.label}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Live candles from gainzalgo.com/charts · real-time market feed,
              tailored for the terminal
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {last && (
            <div className="flex items-baseline gap-2 tabular-nums">
              <span
                data-testid="gainz-last-price"
                className="font-mono text-lg font-bold"
              >
                {formatGainzPrice(last.close, meta.decimals)}
              </span>
              <span
                className={`text-xs font-semibold ${
                  up ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {up ? "+" : ""}
                {change.toFixed(meta.decimals)} ({up ? "+" : ""}
                {changePct.toFixed(2)}%)
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={refresh}
            aria-label="Reload GainzAlgo candles"
            title="Reload candles"
            className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw
              className={`size-3.5 ${status === "loading" ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 p-3 sm:p-4">
        {/* Toolbar — market, timeframes, indicator plugin */}
        <div className="flex min-w-0 flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <label className="flex min-w-0 items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="hidden sm:inline">Market</span>
              <select
                data-testid="gainz-symbol"
                aria-label="Market"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="h-8 w-full min-w-0 rounded-md border border-border bg-card px-2 text-xs font-semibold tracking-normal text-foreground outline-none transition-colors focus:border-amber-400/60 sm:w-[196px]"
              >
                {GAINZ_SYMBOLS.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="hidden sm:inline">Indicator</span>
              <select
                data-testid="gainz-strategy"
                aria-label="Buy/sell indicator plugin"
                value={strategyId}
                onChange={(e) => setStrategyId(e.target.value)}
                className="h-8 w-full min-w-0 rounded-md border border-border bg-card px-2 text-xs font-semibold tracking-normal text-foreground outline-none transition-colors focus:border-amber-400/60 sm:w-[210px]"
              >
                <option value="off">Off</option>
                {plugins.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div
            data-testid="gainz-timeframes"
            role="group"
            aria-label="Timeframe"
            className="flex min-w-0 max-w-full items-center gap-0.5 self-start overflow-x-auto rounded-lg border border-border bg-card p-1 sm:gap-1 xl:self-auto"
          >
            {GAINZ_INTERVALS.map((tf) => (
              <button
                key={tf.id}
                type="button"
                data-testid={`gainz-tf-${tf.id}`}
                aria-pressed={intervalId === tf.id}
                onClick={() => setIntervalId(tf.id)}
                className={`shrink-0 rounded-md px-2 py-1.5 text-[10px] font-bold tracking-wide transition-colors sm:px-2.5 sm:text-[11px] ${
                  intervalId === tf.id
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        {status === "reconnecting" && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
            <AlertTriangle className="size-3.5 shrink-0" />
            Feed interrupted — retrying automatically. Showing the last real
            candles.
          </div>
        )}

        {/* Plugin upload — external indicator plugins delivered as ZIP files. */}
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent">
            <input
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  await install(file);
                } catch (err) {
                  window.alert(
                    err instanceof Error ? err.message : "Upload failed.",
                  );
                } finally {
                  e.target.value = "";
                }
              }}
            />
            Upload indicator (ZIP)
          </label>
          {onToggleAutoTrade && (
            <button
              type="button"
              onClick={onToggleAutoTrade}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                autoTradeEnabled
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              Auto-trade {autoTradeEnabled ? "ON" : "OFF"}
            </button>
          )}
          {plugins.length === 0 ? (
            <span className="text-muted-foreground">
              No external indicator plugins installed. Upload a ZIP to enable
              buy/sell signals.
            </span>
          ) : (
            plugins.map((p) => (
              <span
                key={p.id}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[10px] font-semibold text-foreground"
              >
                {p.name}
                <button
                  type="button"
                  aria-label={`Remove ${p.name}`}
                  onClick={() => uninstall(p.id)}
                  className="text-muted-foreground hover:text-rose-400"
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>

        {/* Chart */}
        <div className="overflow-hidden rounded-xl border border-border/60 bg-gradient-to-b from-black/20 to-transparent p-1">
          {bars.length > 0 ? (
            <GainzCandleChart
              key={`${symbol}:${intervalId}`}
              bars={bars}
              signals={signals}
              decimals={meta.decimals}
              intervalSeconds={interval.seconds}
              symbolLabel={meta.symbol}
              className={`${CHART_HEIGHT} w-full`}
            />
          ) : (
            <div
              className={`flex ${CHART_HEIGHT} w-full flex-col items-center justify-center gap-2 px-4 text-center`}
            >
              {status === "loading" && (
                <>
                  <Loader2 className="size-5 animate-spin text-amber-400" />
                  <p className="text-xs text-muted-foreground">
                    Loading live GainzAlgo candles…
                  </p>
                </>
              )}
              {status === "error" && (
                <>
                  <AlertTriangle className="size-5 text-rose-400" />
                  <p className="text-xs text-foreground">
                    {error ?? "The GainzAlgo feed is unavailable."}
                  </p>
                  <p className="max-w-sm text-[11px] text-muted-foreground">
                    No candles are shown until the live feed responds. Retrying
                    automatically.
                  </p>
                  <button
                    type="button"
                    onClick={refresh}
                    className="mt-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent"
                  >
                    Retry now
                  </button>
                </>
              )}
              {status === "empty" && (
                <>
                  <AlertTriangle className="size-5 text-amber-400" />
                  <p className="text-xs text-muted-foreground">
                    No candles returned for {meta.symbol} · {intervalId} yet.
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        {/* Strategy + signal readout */}
        <div className="flex flex-col gap-2 text-[11px] text-muted-foreground lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1">
            {strategy ? (
              <>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold text-foreground">
                    {strategy.name}
                  </span>
                  {indicator?.rsi != null && (
                    <span>
                      RSI(14){" "}
                      <b className="font-mono text-foreground">
                        {indicator.rsi.toFixed(1)}
                      </b>
                    </span>
                  )}
                  {indicator?.atr != null && (
                    <span>
                      ATR(14){" "}
                      <b className="font-mono text-foreground">
                        {formatGainzPrice(indicator.atr, meta.decimals)}
                      </b>
                    </span>
                  )}
                  <span>
                    {signals.length} signal{signals.length === 1 ? "" : "s"} in
                    loaded candles
                  </span>
                </p>
                <p>{describeGainzStrategy(strategy)}</p>
                {lastSignal ? (
                  <p
                    data-testid="gainz-last-signal"
                    className="flex flex-wrap items-center gap-x-2 gap-y-1"
                  >
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        lastSignal.direction === "buy"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {lastSignal.direction === "buy" ? "BUY" : "SELL"}
                    </span>
                    <span>
                      @{" "}
                      <b className="font-mono text-foreground">
                        {formatGainzPrice(lastSignal.price, meta.decimals)}
                      </b>
                    </span>
                    {lastSignal.takeProfit != null && (
                      <span>
                        TP{" "}
                        <b className="font-mono text-emerald-300">
                          {formatGainzPrice(
                            lastSignal.takeProfit,
                            meta.decimals,
                          )}
                        </b>
                      </span>
                    )}
                    {lastSignal.stopLoss != null && (
                      <span>
                        SL{" "}
                        <b className="font-mono text-rose-300">
                          {formatGainzPrice(
                            lastSignal.stopLoss,
                            meta.decimals,
                          )}
                        </b>
                      </span>
                    )}
                    <span>
                      ·{" "}
                      {new Date(lastSignal.time * 1000).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}
                    </span>
                  </p>
                ) : (
                  <p>
                    No signal yet with {strategy.name} on {meta.symbol} ·{" "}
                    {intervalId}.
                  </p>
                )}
              </>
            ) : (
              <p>
                Indicators off. Pick a GainzAlgo plugin to show BUY/SELL
                signals and TP/SL levels on the chart.
              </p>
            )}
            <p className="text-[10px] text-muted-foreground/70">
              Live candles from gainzalgo.com/charts (real market feed, polled
              every few seconds). Signals are computed on the device from
              those candles with the selected GainzAlgo preset rules; they are
              not trade advice.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 text-[10px]">
            {lastSync && (
              <span>
                Synced{" "}
                {new Date(lastSync).toLocaleTimeString("en-US", {
                  hour12: false,
                })}
              </span>
            )}
            <span className="rounded border border-border px-1.5 py-0.5 font-semibold uppercase tracking-wider">
              Data: GainzAlgo
            </span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
