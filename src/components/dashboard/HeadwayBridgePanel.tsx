/**
 * Headway Bridge Panel — Playwright-based browser automation for Headway.
 *
 * Offers two modes:
 *   1. AUTOMATIC — one-click auto-discovery and connection to a running bridge
 *   2. MANUAL — step-by-step setup with download links and env configuration
 *
 * Includes SL/TP signal display derived from AI consensus for Headway CFD trades.
 * Manual mode shows editable SL/TP fields; Auto mode computes and sends to bridge.
 */
import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  RefreshCw,
  Server,
  Wifi,
  WifiOff,
  MousePointer,
  MousePointerClick,
  Zap,
  Settings,
  Loader2,
  AlertTriangle,
  Check,
  Shield,
  Target,
  TrendingUp,
  TrendingDown,
} from "lucide-react";
import { getPairConfig } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { useAction } from "convex/react";
import { api } from "@/convex/_generated/api";

type SetupMode = "automatic" | "manual";
type SltpMode = "auto" | "manual";

interface Health {
  connected: boolean;
  browserReady?: boolean;
  headwaySession?: string;
  uptime?: number;
  error?: string;
}

interface SltpValues {
  stopLoss: number;
  takeProfit: number;
  riskReward: string;
}

/**
 * Compute SL/TP from signal consensus, direction, timeframe, and volatility.
 * For Gold CFD (XAUUSD): uses ATR-like scaling based on timeframe and confidence.
 *
 * Higher consensus → tighter SL relative to TP (better R:R).
 * Longer timeframe → wider stops to avoid noise.
 */
function computeSltp(
  consensus: number,
  direction: "BUY" | "SELL",
  timeframeSeconds: number,
  volatilityRatio: number,
  entryPrice: number,
  pairId?: string,
): SltpValues {
  // Base ATR — scales with timeframe and pair-specific volatility config.
  const pairConfig = getPairConfig(pairId ?? "Gold OTC");
  const tfIndex =
    timeframeSeconds <= 10 ? 0
    : timeframeSeconds <= 30 ? 1
    : timeframeSeconds <= 60 ? 2
    : timeframeSeconds <= 180 ? 3
    : timeframeSeconds <= 300 ? 4 : 5;
  const baseATR = pairConfig.atrByTimeframe[tfIndex];

  // Scale by current volatility (choppy markets = wider stops)
  const atr = baseATR * Math.max(0.8, volatilityRatio);

  // Consensus multiplier: 90%+ → 1.0x (tight), 80-89% → 1.2x, <80% → 1.5x
  const consensusMult =
    consensus >= 90 ? 1.0 : consensus >= 80 ? 1.2 : 1.5;

  // SL: 1.2x ATR scaled by consensus
  const slPips = Math.round(atr * 1.2 * consensusMult * 100) / 100;
  // TP: 2.0x ATR scaled inversely by consensus (confident = closer TP = faster win)
  const tpPips = Math.round(atr * 2.0 * (2 - consensusMult) * 100) / 100;

  const riskReward = (tpPips / slPips).toFixed(2);

  if (direction === "BUY") {
    return {
      stopLoss: Math.round((entryPrice - slPips) * 100) / 100,
      takeProfit: Math.round((entryPrice + tpPips) * 100) / 100,
      riskReward,
    };
  }
  return {
    stopLoss: Math.round((entryPrice + slPips) * 100) / 100,
    takeProfit: Math.round((entryPrice - tpPips) * 100) / 100,
    riskReward,
  };
}

export function HeadwayBridgePanel({ t }: { t: TradingTerminal }) {
  const bridgeHealth = useAction(api.trading.headwayBridge.bridgeHealth);
  const autoSetup = useAction(api.trading.headwayBridge.autoSetup);

  const [mode, setMode] = useState<SetupMode>("automatic");
  const [health, setHealth] = useState<Health | null>(null);
  // The mount check starts immediately, so `checking` begins true and the
  // effect below never sets state synchronously.
  const [checking, setChecking] = useState(true);
  const [autoSetupResult, setAutoSetupResult] = useState<{
    status: "idle" | "probing" | "found" | "not-found";
    url?: string;
    autoDetected?: boolean;
  }>({ status: "idle" });

  // --- SL/TP state ---
  const [sltpMode, setSltpMode] = useState<SltpMode>("auto");
  const [manualSl, setManualSl] = useState("");
  const [manualTp, setManualTp] = useState("");

  const checkHealth = useCallback(async () => {
    try {
      const result = await bridgeHealth();
      setHealth(result);
    } catch {
      setHealth({ connected: false, error: "Bridge server unreachable" });
    } finally {
      setChecking(false);
    }
  }, [bridgeHealth]);

  // Mount check — the fetch runs in an async task and only sets state AFTER
  // it awaits, so the effect body itself never triggers a cascading render.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await bridgeHealth();
        if (!cancelled) setHealth(result);
      } catch {
        if (!cancelled) {
          setHealth({ connected: false, error: "Bridge server unreachable" });
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridgeHealth]);

  const runAutoSetup = useCallback(async () => {
    setAutoSetupResult({ status: "probing" });
    try {
      const result = await autoSetup();
      if (result.connected) {
        setAutoSetupResult({
          status: "found",
          url: result.url,
          autoDetected: result.autoDetected,
        });
        setHealth({
          connected: true,
          browserReady: result.browserReady,
          headwaySession: result.headwaySession,
          uptime: result.uptime,
        });
      } else {
        setAutoSetupResult({ status: "not-found" });
        setHealth({
          connected: false,
          error: result.error ?? "Bridge server not detected",
        });
      }
    } catch {
      setAutoSetupResult({ status: "not-found" });
      setHealth({ connected: false, error: "Auto-setup failed" });
    }
  }, [autoSetup]);

  // --- SL/TP computation from live signal ---
  const signal = t.signal;
  const entryPrice = t.candles[t.candles.length - 1]?.close ?? 2300;

  const computedSltp = useMemo(() => {
    if (!signal || signal.consensus < 60) return null;
    return computeSltp(
      signal.consensus,
      signal.direction as "BUY" | "SELL",
      t.timeframe.seconds,
      t.volatilityRatio,
      entryPrice,
      t.pair,
    );
  }, [signal, t.timeframe.seconds, t.volatilityRatio, entryPrice, t.pair]);

  // Active SL/TP values: auto-computed or manually entered
  const activeSltp: SltpValues | null = useMemo(() => {
    if (sltpMode === "manual") {
      const sl = parseFloat(manualSl);
      const tp = parseFloat(manualTp);
      if (!isNaN(sl) && !isNaN(tp) && sl > 0 && tp > 0) {
        const rr = Math.abs(tp - entryPrice) / Math.abs(sl - entryPrice);
        return {
          stopLoss: sl,
          takeProfit: tp,
          riskReward: isNaN(rr) ? "—" : rr.toFixed(2),
        };
      }
      return null;
    }
    return computedSltp;
  }, [sltpMode, manualSl, manualTp, computedSltp, entryPrice]);

  const formatUptime = (seconds?: number) => {
    if (!seconds) return "—";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}h ${m}m ${s}s`;
  };

  const statusColor = health?.connected
    ? health.browserReady
      ? "text-emerald-400"
      : "text-amber-400"
    : "text-rose-400";

  const statusLabel = health?.connected
    ? health.browserReady
      ? "Playwright Ready"
      : "Server OK, Browser Warming Up"
    : "Bridge Offline";

  const directionLabel = signal?.direction === "BUY" ? "LONG" : "SHORT";
  const directionColor =
    signal?.direction === "BUY" ? "text-emerald-400" : "text-rose-400";
  const DirectionIcon =
    signal?.direction === "BUY" ? TrendingUp : TrendingDown;

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between gap-2 text-sm">
          <span className="flex items-center gap-2">
            <Server className="size-4 text-amber-400" />
            Headway Playwright Bridge
          </span>
          <button
            type="button"
            onClick={() => {
              setChecking(true);
              void checkHealth();
            }}
            disabled={checking}
            className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Refresh status"
          >
            <RefreshCw
              className={`size-3 ${checking ? "animate-spin" : ""}`}
            />
          </button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Status bar */}
        <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-card/60 px-3 py-2">
          {health?.connected ? (
            <Wifi className={`size-4 ${statusColor}`} />
          ) : (
            <WifiOff className="size-4 text-rose-400" />
          )}
          <div className="flex-1">
            <p className={`text-xs font-semibold ${statusColor}`}>
              {statusLabel}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {health?.connected
                ? `Session: ${health.headwaySession ?? "unknown"} · Uptime: ${formatUptime(health.uptime)}`
                : health?.error ?? "Start the bridge server to connect"}
            </p>
          </div>
        </div>

        {/* ──────────────────────────────────────────────────────────────────
            SL/TP SIGNAL DISPLAY — Consensus-based for Headway CFD trades
            ────────────────────────────────────────────────────────────────── */}
        <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
              SL / TP Signal · Headway CFD
            </p>
            {/* SL/TP mode toggle */}
            <div className="flex rounded border border-border/50 p-0.5">
              <button
                type="button"
                onClick={() => setSltpMode("auto")}
                className={`rounded px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-wider transition-all ${
                  sltpMode === "auto"
                    ? "bg-emerald-400/15 text-emerald-300"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Zap className="mr-0.5 inline size-2.5" />
                Auto
              </button>
              <button
                type="button"
                onClick={() => setSltpMode("manual")}
                className={`rounded px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-wider transition-all ${
                  sltpMode === "manual"
                    ? "bg-amber-400/15 text-amber-300"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Settings className="mr-0.5 inline size-2.5" />
                Manual
              </button>
            </div>
          </div>

          {/* Signal direction + consensus badge */}
          {signal && signal.consensus >= 60 ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <DirectionIcon className={`size-3.5 ${directionColor}`} />
                  <span
                    className={`text-xs font-extrabold ${directionColor}`}
                  >
                    {directionLabel}
                  </span>
                  <span className="rounded bg-border/60 px-1 py-0.5 text-[8px] font-bold text-muted-foreground">
                    XAUUSD CFD
                  </span>
                </div>
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[8px] font-extrabold ${
                    signal.consensus >= 90
                      ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                      : signal.consensus >= 80
                        ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                        : "border-border text-muted-foreground"
                  }`}
                >
                  {signal.consensus}% consensus
                </span>
              </div>

              {/* Entry price */}
              <div className="flex items-center justify-between rounded border border-border/40 bg-background/40 px-2 py-1">
                <span className="text-[8px] font-bold uppercase tracking-wider text-muted-foreground">
                  Entry
                </span>
                <span className="font-mono text-[10px] font-bold text-foreground">
                  {entryPrice.toFixed(2)}
                </span>
              </div>

              {/* SL / TP values */}
              {sltpMode === "auto" && computedSltp ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="rounded border border-rose-400/30 bg-rose-400/5 px-2 py-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[8px] font-extrabold uppercase tracking-wider text-rose-300">
                        <Shield className="mr-0.5 inline size-2.5" />
                        Stop Loss
                      </span>
                    </div>
                    <p className="font-mono text-xs font-extrabold text-rose-300">
                      {computedSltp.stopLoss.toFixed(2)}
                    </p>
                  </div>
                  <div className="rounded border border-emerald-400/30 bg-emerald-400/5 px-2 py-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[8px] font-extrabold uppercase tracking-wider text-emerald-300">
                        <Target className="mr-0.5 inline size-2.5" />
                        Take Profit
                      </span>
                    </div>
                    <p className="font-mono text-xs font-extrabold text-emerald-300">
                      {computedSltp.takeProfit.toFixed(2)}
                    </p>
                  </div>
                </div>
              ) : sltpMode === "manual" ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="mb-0.5 block text-[8px] font-extrabold uppercase tracking-wider text-rose-300">
                      <Shield className="mr-0.5 inline size-2.5" />
                      Stop Loss
                    </label>
                    <input
                      type="number"
                      value={manualSl}
                      onChange={(e) => setManualSl(e.target.value)}
                      placeholder={entryPrice.toFixed(2)}
                      step="0.01"
                      className="w-full rounded border border-rose-400/30 bg-background/60 px-2 py-1 font-mono text-[10px] font-bold text-rose-300 placeholder:text-muted-foreground/40 focus:border-rose-400/60 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[8px] font-extrabold uppercase tracking-wider text-emerald-300">
                      <Target className="mr-0.5 inline size-2.5" />
                      Take Profit
                    </label>
                    <input
                      type="number"
                      value={manualTp}
                      onChange={(e) => setManualTp(e.target.value)}
                      placeholder={entryPrice.toFixed(2)}
                      step="0.01"
                      className="w-full rounded border border-emerald-400/30 bg-background/60 px-2 py-1 font-mono text-[10px] font-bold text-emerald-300 placeholder:text-muted-foreground/40 focus:border-emerald-400/60 focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div className="rounded border border-border/40 bg-background/40 px-2 py-2 text-center">
                  <p className="text-[9px] text-muted-foreground">
                    Waiting for AI consensus signal (≥60%)…
                  </p>
                </div>
              )}

              {/* Risk:Reward + mode indicator */}
              {activeSltp && (
                <div className="flex items-center justify-between rounded border border-border/40 bg-background/40 px-2 py-1">
                  <span className="text-[8px] font-bold uppercase tracking-wider text-muted-foreground">
                    Risk : Reward
                  </span>
                  <span
                    className={`font-mono text-[10px] font-extrabold ${
                      parseFloat(activeSltp.riskReward) >= 1.5
                        ? "text-emerald-300"
                        : parseFloat(activeSltp.riskReward) >= 1.0
                          ? "text-amber-300"
                          : "text-rose-300"
                    }`}
                  >
                    1 : {activeSltp.riskReward}
                  </span>
                </div>
              )}

              {/* Input mode badge */}
              <div className="flex items-center justify-between rounded border border-border/40 bg-background/40 px-2 py-1">
                <span className="text-[8px] font-bold uppercase tracking-wider text-muted-foreground">
                  SL/TP Input
                </span>
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[8px] font-extrabold ${
                    sltpMode === "auto"
                      ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                      : "border-amber-400/30 bg-amber-400/10 text-amber-300"
                  }`}
                >
                  {sltpMode === "auto"
                    ? "AUTO — Sent to Bridge"
                    : "MANUAL — Enter on Broker"}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded border border-border/40 bg-background/40 px-2 py-3 text-center">
              <p className="text-[9px] text-muted-foreground">
                {signal
                  ? `Consensus ${signal.consensus}% — below 60% threshold`
                  : "No active signal — waiting for AI consensus…"}
              </p>
            </div>
          )}
        </div>

        {/* Mode tabs */}
        <div className="flex rounded-lg border border-border/50 bg-card/60 p-0.5">
          <button
            type="button"
            onClick={() => setMode("automatic")}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-widest transition-all ${
              mode === "automatic"
                ? "bg-emerald-400/15 text-emerald-300 shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Zap className="size-3" />
            Automatic
          </button>
          <button
            type="button"
            onClick={() => setMode("manual")}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-widest transition-all ${
              mode === "manual"
                ? "bg-amber-400/15 text-amber-300 shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Settings className="size-3" />
            Manual
          </button>
        </div>

        {/* ─── AUTOMATIC MODE ─── */}
        {mode === "automatic" && (
          <div className="space-y-3">
            {autoSetupResult.status === "idle" && (
              <Button
                onClick={runAutoSetup}
                disabled={checking}
                className="w-full bg-emerald-600 text-white hover:bg-emerald-500"
                size="sm"
              >
                <Zap className="mr-1.5 size-3.5" />
                Auto-Connect to Bridge Server
              </Button>
            )}

            {autoSetupResult.status === "probing" && (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-400/5 px-3 py-4">
                <Loader2 className="size-4 animate-spin text-emerald-400" />
                <span className="text-xs text-emerald-300">
                  Probing ports for Playwright bridge…
                </span>
              </div>
            )}

            {autoSetupResult.status === "found" && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-400/5 px-3 py-2">
                  <Check className="size-4 text-emerald-400" />
                  <div className="flex-1">
                    <p className="text-xs font-semibold text-emerald-300">
                      Bridge Detected
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {autoSetupResult.autoDetected
                        ? `Auto-discovered on ${autoSetupResult.url}`
                        : `Connected via configured URL`}
                    </p>
                    {activeSltp && sltpMode === "auto" && (
                      <p className="text-[9px] text-emerald-400/80">
                        SL/TP auto-sent to bridge: SL{" "}
                        {activeSltp.stopLoss.toFixed(2)} / TP{" "}
                        {activeSltp.takeProfit.toFixed(2)}
                      </p>
                    )}
                  </div>
                </div>
                <Button
                  onClick={runAutoSetup}
                  variant="outline"
                  size="sm"
                  className="w-full"
                >
                  <RefreshCw className="mr-1.5 size-3" />
                  Re-scan
                </Button>
              </div>
            )}

            {autoSetupResult.status === "not-found" && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2">
                  <AlertTriangle className="size-4 text-amber-400" />
                  <div className="flex-1">
                    <p className="text-xs font-semibold text-amber-300">
                      No Bridge Found
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      Start the Playwright bridge on your VPS, then try again.
                    </p>
                  </div>
                </div>
                <Button
                  onClick={runAutoSetup}
                  variant="outline"
                  size="sm"
                  className="w-full"
                >
                  <RefreshCw className="mr-1.5 size-3" />
                  Retry Auto-Scan
                </Button>
              </div>
            )}

            {/* Click mode indicator */}
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-2 rounded-lg border border-emerald-400/20 bg-emerald-400/5 px-2 py-1.5">
                <MousePointerClick className="size-3 text-emerald-400" />
                <div>
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-emerald-300">
                    Manual Mode
                  </p>
                  <p className="text-[8px] text-muted-foreground">
                    Physical mouse clicks
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-400/5 px-2 py-1.5">
                <MousePointer className="size-3 text-amber-400" />
                <div>
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
                    Auto Mode
                  </p>
                  <p className="text-[8px] text-muted-foreground">
                    Programmatic clicks
                  </p>
                </div>
              </div>
            </div>

            {/* Auto setup steps */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                How automatic setup works
              </p>
              <ol className="space-y-0.5 text-[9px] text-muted-foreground/80">
                <li>1. Start bridge server on your VPS (with Playwright installed)</li>
                <li>2. Click "Auto-Connect" — scans common ports automatically</li>
                <li>3. Bridge detected → trades route through Playwright in real time</li>
                {sltpMode === "auto" && activeSltp && (
                  <li>4. SL/TP auto-computed from consensus signal and sent to bridge</li>
                )}
              </ol>
            </div>
          </div>
        )}

        {/* ─── MANUAL MODE ─── */}
        {mode === "manual" && (
          <div className="space-y-3">
            {/* Timeframes */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                Supported Timeframes
              </p>
              <div className="flex flex-wrap gap-1">
                {["10s", "30s", "1m", "3m", "5m", "10m"].map((tf) => (
                  <span
                    key={tf}
                    className={`rounded border px-1.5 py-0.5 text-[8px] font-bold ${
                      t.timeframe.id === tf
                        ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    {tf}
                  </span>
                ))}
              </div>
            </div>

            {/* Setup instructions */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                Manual setup steps
              </p>
              <ol className="space-y-0.5 text-[9px] text-muted-foreground/80">
                <li>1. Install Playwright: <code className="text-emerald-400/80">npm install playwright</code></li>
                <li>2. Start the bridge server: <code className="text-emerald-400/80">node bridge-server.js</code></li>
                <li>3. Set <code className="text-emerald-400/80">HEADWAY_BRIDGE_URL</code> in Convex Keys</li>
                <li>4. Enter Headway credentials in bridge server config</li>
                <li>5. Turn ON Auto-route in Trade Execution panel</li>
                <li>6. Bridge auto-logs in to hw.online and executes trades</li>
              </ol>
            </div>

            {/* Env snippet */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                Convex env variables
              </p>
              <pre className="overflow-x-auto font-mono text-[9px] text-muted-foreground/80">
                {`HEADWAY_BRIDGE_URL=http://127.0.0.1:9878\nHEADWAY_BRIDGE_SECRET=your_secret`}
              </pre>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
