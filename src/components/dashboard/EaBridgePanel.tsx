/**
 * EA Bridge Panel — InstaForex MetaTrader Expert Advisor setup panel.
 *
 * Offers two modes:
 *   1. AUTOMATIC — one-click auto-discovery and connection to a running bridge
 *   2. MANUAL — step-by-step setup with download links and env configuration
 */
import { useState, useEffect, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Download,
  RefreshCw,
  Server,
  Wifi,
  WifiOff,
  FileCode,
  Copy,
  Check,
  Zap,
  Settings,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { useAction } from "convex/react";
import { api } from "@/convex/_generated/api";

type SetupMode = "automatic" | "manual";

interface Health {
  connected: boolean;
  eaConnected?: boolean;
  mt45Terminal?: string;
  uptime?: number;
  error?: string;
}

export function EaBridgePanel(_props: { t: TradingTerminal }) {
  const bridgeHealth = useAction(api.trading.eaBridge.bridgeHealth);
  const autoSetup = useAction(api.trading.eaBridge.autoSetup);

  const [mode, setMode] = useState<SetupMode>("automatic");
  const [health, setHealth] = useState<Health | null>(null);
  // The mount check starts immediately, so `checking` begins true and the
  // effect below never sets state synchronously.
  const [checking, setChecking] = useState(true);
  const [copied, setCopied] = useState(false);
  const [autoSetupResult, setAutoSetupResult] = useState<{
    status: "idle" | "probing" | "found" | "not-found";
    url?: string;
    autoDetected?: boolean;
  }>({ status: "idle" });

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
          eaConnected: result.eaConnected,
          mt45Terminal: result.mt45Terminal,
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

  const formatUptime = (seconds?: number) => {
    if (!seconds) return "—";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}h ${m}m ${s}s`;
  };

  const bridgeUrl = autoSetupResult.url ?? "http://127.0.0.1:9876";
  const envSnippet = `INSTAFX_EA_BRIDGE_URL=${bridgeUrl}\\nINSTAFX_EA_BRIDGE_SECRET=your_secret_here`;

  const copyEnvSnippet = () => {
    navigator.clipboard.writeText(envSnippet).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const statusColor = health?.connected
    ? health.eaConnected
      ? "text-emerald-400"
      : "text-amber-400"
    : "text-rose-400";

  const statusLabel = health?.connected
    ? health.eaConnected
      ? "EA Connected"
      : "Server OK, EA Disconnected"
    : "Bridge Offline";

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between gap-2 text-sm">
          <span className="flex items-center gap-2">
            <Server className="size-4 text-amber-400" />
            InstaForex EA Bridge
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
                ? `MT4/5: ${health.mt45Terminal ?? "unknown"} · Uptime: ${formatUptime(health.uptime)}`
                : health?.error ?? "Start the bridge server to connect"}
            </p>
          </div>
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
                  Probing ports for bridge server…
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
                      Start the bridge server on your VPS, then try again.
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

            {/* Auto setup steps */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                How automatic setup works
              </p>
              <ol className="space-y-0.5 text-[9px] text-muted-foreground/80">
                <li>1. Start bridge server on your VPS (same machine as MT4/5)</li>
                <li>2. Click "Auto-Connect" — scans common ports automatically</li>
                <li>3. Bridge detected → trades route through EA in real time</li>
              </ol>
            </div>
          </div>
        )}

        {/* ─── MANUAL MODE ─── */}
        {mode === "manual" && (
          <div className="space-y-3">
            {/* Download links */}
            <div className="grid grid-cols-2 gap-2">
              <a
                href="/instaforex-ea-bridge/InstaForexEA_BinaryAI.mq5"
                download
                className="group flex items-center justify-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2 py-2 text-[10px] font-extrabold uppercase tracking-widest text-emerald-300 transition-all hover:border-emerald-400/60 hover:bg-emerald-400/20 active:scale-[0.98]"
              >
                <Download className="size-3.5 transition-transform group-hover:translate-y-0.5" />
                MQL5 EA
                <FileCode className="size-3 text-emerald-400/60" />
              </a>
              <a
                href="/instaforex-ea-bridge/InstaForexEA_BinaryAI_MQL4.mq4"
                download
                className="group flex items-center justify-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2 py-2 text-[10px] font-extrabold uppercase tracking-widest text-amber-300 transition-all hover:border-amber-400/60 hover:bg-amber-400/20 active:scale-[0.98]"
              >
                <Download className="size-3.5 transition-transform group-hover:-translate-y-0.5" />
                MQL4 EA
                <FileCode className="size-3 text-amber-400/60" />
              </a>
            </div>
            <a
              href="/instaforex-ea-bridge/bridge-server.js"
              download
              className="group flex items-center justify-center gap-1.5 rounded-lg border border-border/50 bg-card/60 px-2 py-2 text-[10px] font-extrabold uppercase tracking-widest text-muted-foreground transition-all hover:border-border hover:bg-accent hover:text-foreground active:scale-[0.98]"
            >
              <Download className="size-3.5 transition-transform group-hover:translate-y-0.5" />
              Bridge Server (Node.js)
            </a>

            {/* Env snippet */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <div className="mb-1 flex items-center justify-between">
                <p className="text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                  Convex env variables
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 text-[9px]"
                  onClick={copyEnvSnippet}
                >
                  {copied ? (
                    <Check className="size-3 text-emerald-400" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <pre className="overflow-x-auto font-mono text-[9px] text-muted-foreground/80">
                {envSnippet}
              </pre>
            </div>

            {/* Setup instructions */}
            <div className="rounded-lg border border-border/50 bg-card/60 p-2">
              <p className="mb-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
                Manual setup steps
              </p>
              <ol className="space-y-0.5 text-[9px] text-muted-foreground/80">
                <li>1. Start the bridge server: <code className="text-emerald-400/80">node bridge-server.js</code></li>
                <li>2. Set <code className="text-emerald-400/80">INSTAFX_EA_BRIDGE_URL</code> in Convex Keys</li>
                <li>3. Download &amp; install the EA (.mq4/.mq5) in MT4/5</li>
                <li>4. Attach EA to any Gold (XAUUSD) chart</li>
                <li>5. Enable &quot;Allow Algo Trading&quot; (MT5) or &quot;Allow live trading&quot; (MT4)</li>
                <li>6. Turn ON Auto-route in the Trade Execution panel</li>
              </ol>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
