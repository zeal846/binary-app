import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ExecutionPipeline } from "@/components/dashboard/ExecutionPipeline";
import { TradeThroughPanel } from "@/components/dashboard/TradeThroughPanel";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  BROKERS,
  CONFIDENCE_GUIDE,
  MIN_DAILY_ORDER_LIMIT,
  SYNC_FRESH_MS,
  TIMEFRAMES,
  TRADE_PAIR,
  getPairConfig,
} from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import type { BoosterBand } from "@/lib/booster";
import { BAND_LABEL } from "@/lib/booster";
import {
  clockTime,
  formatCountdown,
  formatUsd,
} from "@/lib/trading-utils";
import {
  playGuardAlertSound,
  playLossSound,
  playWinSound,
} from "@/lib/alert-sound";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ExternalLink,
  Gauge,
  Minus,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";

/** Inline component: add a custom Telegram channel URL to the NLP bot. */
function TelegramChannelAdd({ onAdd }: { onAdd: (url: string) => void }) {
  const [input, setInput] = useState("");
  const handleSubmit = () => {
    if (!input.trim()) return;
    onAdd(input.trim());
    setInput("");
  };
  return (
    <div className="flex items-center gap-1">
      <input
        type="url"
        placeholder="Add Telegram channel URL…"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSubmit();
        }}
        className="flex-1 rounded border border-border/60 bg-card/60 px-2 py-1 text-[9px] text-foreground placeholder:text-muted-foreground/40 focus:border-cyan-400/60 focus:outline-none"
      />
      <button
        onClick={handleSubmit}
        className="flex items-center gap-0.5 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[8px] font-bold text-cyan-400 transition-colors hover:bg-cyan-500/20"
      >
        <Plus className="h-2.5 w-2.5" />
        Add
      </button>
    </div>
  );
}

/** Trade Execution — mode, strategy gate, risk, payout guard, sounds, daily
 *  target/stop, order budget and the Buy/Sell buttons. */
export function TradePanel({ t }: { t: TradingTerminal }) {
  const brokerMeta =
    BROKERS.find((b) => b.id === t.broker) ?? BROKERS[0];
  const brokerLabel = t.broker ? brokerMeta.label : "—";
  // Subscriber live trade usage — only shown when the feed is "live" and the
  // signed-in user is a subscriber (not the operator).
  const myAccess = useQuery(api.subscriptions.myAccess);
  // One-click trade-through: persist the EXACT ticket of the trade currently
  // running + open that broker's cabinet so the operator confirms it there.
  const routeToBroker = useMutation(api.trading.tradeRoutes.route);
  const handleTradeThrough = () => {
    const open = t.openTrade;
    if (!open) return;
    window.open(brokerMeta.portalUrl, "_blank", "noopener,noreferrer");
    void routeToBroker({
      broker: t.broker,
      brokerLabel,
      pair: open.pair,
      direction: open.direction,
      amount: open.amount,
      payoutPct: open.payoutPct,
      expirySeconds: open.expirySeconds,
    })
      .then(() =>
        toast(
          `Trade ticket routed to ${brokerLabel} — confirm this exact ${open.direction} ${open.pair} in the cabinet.`,
        ),
      )
      .catch(() => {});
  };

  // Feed-mode gate (mirrors the server-side `place` rule): the SIMULATED feed
  // only works on the local demo account; the DEMO feed only works on the
  // demo account while its real-time demo balance is synchronously connected;
  // the LIVE feed only works while the real-time live balance is
  // synchronously connected. Trades that fail the gate stay on standby —
  // never placed.
  const feedGateError =
    t.feedMode === "simulated" && t.selectedAccount?.accountType !== "demo"
      ? "The simulated feed only works on the local demo account — switch to the demo account or toggle the live feed."
      : t.feedMode === "demo" &&
          t.selectedAccount !== null &&
          (t.selectedAccount.accountType !== "demo" ||
            t.selectedAccount.connected !== true ||
            t.selectedAccount.syncedAt == null ||
            // The hook's 200ms `now` ticker keeps this comparison pure (no
            // impure Date.now() call during render — it re-evaluates on tick).
            t.now - t.selectedAccount.syncedAt > SYNC_FRESH_MS)
        ? "The demo feed needs this broker account's real-time demo balance synchronously connected — sync it from the terminal (S) before trading it."
        : t.feedMode === "live" &&
            t.selectedAccount !== null &&
            (t.selectedAccount.connected !== true ||
              t.selectedAccount.syncedAt == null ||
              // The hook's 200ms `now` ticker keeps this comparison pure (no
              // impure Date.now() call during render — it re-evaluates on tick).
              t.now - t.selectedAccount.syncedAt > SYNC_FRESH_MS)
          ? "The live feed needs this broker account's real-time balance synchronously connected — sync it from the terminal (S) before trading it."
          : null;

  const canTrade =
    t.mode === "manual" &&
    !t.openTrade &&
    !t.placing &&
    !!t.selectedAccount &&
    // The feed-mode gate — simulated only on demo, live only when synced.
    feedGateError === null &&
    // The balance check runs against the volume-scaled stake the machine will
    // actually place (never above the configured amount).
    t.selectedAccount.balance >= (t.effectiveRiskAmount ?? t.riskAmount);

  const openProgress = t.openTrade
    ? Math.max(
        0,
        Math.min(
          1,
          1 - (t.openTrade.settleAt - t.now) / (t.timeframe.seconds * 1000),
        ),
      )
    : 0;

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Zap className="size-4 text-amber-400" /> Trade Execution
          </CardTitle>
          <Badge className="border-emerald-400/30 bg-emerald-400/10 text-[9px] font-bold text-emerald-300">
            <ShieldCheck className="size-3" /> NO MARTINGALE · FIXED RISK
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {/* Mode */}
        <div>
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Execution mode
          </p>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-card p-1">
            {(["manual", "auto"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => t.changeMode(m)}
                className={`rounded-md py-2 text-xs font-bold uppercase tracking-wide transition-colors ${
                  t.mode === m
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Machine controls — engages execution in BOTH modes */}
        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold">
                {t.running ? "Machine engaged" : "Machine on standby"}
              </p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                {t.running
                  ? t.mode === "manual"
                    ? `Physically clicks BUY/SELL one at a time when consensus ≥ ${t.threshold}%.`
                    : `Auto-executes ${t.pair ?? TRADE_PAIR} when consensus ≥ ${t.threshold}% — non-physical clicks.`
                  : t.mode === "manual"
                    ? "Start the machine to auto-click high-confidence entries."
                    : "Start the bot to scan for high-confidence entries."}
              </p>
            </div>
            <Button
              size="sm"
              onClick={t.toggleRunning}
              className={
                t.running
                  ? "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                  : "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
              }
            >
              {t.running ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
              {t.running ? "Stop" : "Start"}
            </Button>
          </div>
          {/* Visual execution pipeline — scan → guide → mechanism → execute → settle */}
          <ExecutionPipeline t={t} />
        </div>

        {/* Confidence Consensus Guide — the execution gate for manual + auto */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Confidence consensus guide
            </p>
            <button
              type="button"
              onClick={t.toggleConfidenceGuide}
              title={t.confidenceGuideEnabled ? "Turn OFF the guide gate — any consensus level will be accepted" : "Turn ON the guide gate — trades only execute when consensus clears the gate"}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider transition-colors ${
                t.confidenceGuideEnabled
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-rose-400/40 bg-rose-400/10 text-rose-300"
              }`}
            >
              {t.confidenceGuideEnabled ? "ON" : "OFF"}
            </button>
          </div>
          <div className="grid grid-cols-5 gap-1 rounded-lg border border-border bg-card p-1">
            {CONFIDENCE_GUIDE.map((g) => (
              <button
                key={g}
                type="button"
                title={`Execute only when consensus ≥ ${g}%`}
                onClick={() => t.changeConfidenceGate(g)}
                className={`rounded-md px-2 py-1.5 text-[11px] font-bold tabular-nums transition-colors ${
                  t.confidenceGate === g
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                ≥{g}%
              </button>
            ))}
          </div>          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
            {t.confidenceGuideEnabled
              ? "Gates every execution — manual mode holds until consensus clears the guide before physically clicking BUY/SELL; auto mode waits before executing non-physically. Trades below the guide stay on standby."
              : "Guide OFF — the gate is bypassed. The machine accepts any consensus level and executes immediately. Toggle ON to gate trades by the selected threshold."}
          </p>
          <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/60">
            Remembered per broker and timeframe — each broker × timeframe
            context keeps its own gate, so switching brokers or timeframes
            restores the last guide you used for it.
          </p>
        </div>

        {/* Risk amount */}
        <div>
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Risk amount (min $1)
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => t.changeRiskAmount(t.riskAmount - 1)}
              disabled={t.riskAmount <= 1}
            >
              <Minus className="size-3.5" />
            </Button>
            <div className="relative flex-1">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">
                $
              </span>
              <input
                type="number"
                min={1}
                step={1}
                value={t.riskAmount}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) t.changeRiskAmount(v);
                }}
                className="w-full rounded-lg border border-border bg-card py-2 pl-7 pr-3 text-sm font-bold tabular-nums outline-none transition-colors focus:border-amber-400/50 focus:ring-2 focus:ring-amber-400/20"
              />
            </div>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => t.changeRiskAmount(t.riskAmount + 1)}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[1, 5, 10, 25, 50, 100].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => t.changeRiskAmount(v)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-bold tabular-nums transition-colors ${
                  t.riskAmount === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                ${v}
              </button>
            ))}
          </div>
          {/* Volume-scaled stake — choppy markets shrink the actual risk placed. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              data-testid="adaptive-risk-amount"
              title="The machine places this — your configured amount scaled by live market volatility"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold tabular-nums ${
                (t.effectiveRiskAmount ?? t.riskAmount) < t.riskAmount
                  ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                  : "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
              }`}
            >
              stake ${(t.effectiveRiskAmount ?? t.riskAmount).toFixed(0)} · vol{" "}
              {(t.volatilityRatio ?? 1).toFixed(2)}×
            </span>
          </div>
          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
            The machine scales the stake down automatically in volatile markets
            and never risks more than your configured amount — calm markets
            trade the full ${t.riskAmount}.
          </p>
        </div>

        {/* Dissent guard — hold a cleared consensus when agents disagree */}
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <ShieldCheck className="size-3 text-amber-400" />
            Dissent guard (max opposition)
          </p>
          <div className="flex flex-wrap gap-1.5">
            {[20, 30, 40, 50, 60].map((v) => (
              <button
                key={v}
                type="button"
                title={`Hold when ${v}% of agent weight opposes the direction`}
                onClick={() => t.changeMaxDissent(v)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-bold tabular-nums transition-colors ${
                  t.maxDissent === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {v}%
              </button>
            ))}
          </div>
          {/* Context chip — which broker × timeframe this cap is remembered for,
              plus the live volatility-adaptive cap the machine actually gates on. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              data-testid="dissent-context-chip"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-muted-foreground"
            >
              <Activity className="size-2.5 text-amber-400" />
              {brokerLabel} · {t.timeframe.label}
            </span>
            <span
              data-testid="adaptive-dissent-cap"
              title="The machine gates on this — your cap scaled by live market volatility"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold tabular-nums ${
                (t.volatilityRatio ?? 1) > 1.15
                  ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                  : (t.volatilityRatio ?? 1) < 0.85
                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                    : "border-amber-400/30 bg-amber-400/10 text-amber-300"
              }`}
            >
              adaptive cap {t.effectiveMaxDissent ?? t.maxDissent}% · vol{" "}
              {(t.volatilityRatio ?? 1).toFixed(2)}×
            </span>
          </div>
          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
            Even a consensus above the guide is held when the board is split —
            if {t.maxDissent}% of agent weight opposes the direction, the machine
            stays on standby for a clearer read. The cap is adaptive: choppy
            markets tighten it automatically, calm markets loosen it.
          </p>
          <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/60">
            Remembered per broker and timeframe — switching contexts restores
            the last cap you used for it.
          </p>
        </div>

        {/* Payout guard — hold trades when the offered payout is too poor */}
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <ShieldCheck className="size-3 text-amber-400" />
            Payout guard (min payout)
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => t.changeMinPayout(t.minPayout - 5)}
              disabled={t.minPayout <= 50}
            >
              <Minus className="size-3.5" />
            </Button>
            <div className="relative flex-1">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-muted-foreground">
                %
              </span>
              <input
                type="number"
                min={50}
                max={95}
                step={5}
                value={t.minPayout}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) t.changeMinPayout(v);
                }}
                className="w-full rounded-lg border border-border bg-card py-2 pr-8 pl-3 text-center text-sm font-bold tabular-nums outline-none transition-colors focus:border-amber-400/50 focus:ring-2 focus:ring-amber-400/20"
              />
            </div>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => t.changeMinPayout(t.minPayout + 5)}
              disabled={t.minPayout >= 95}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[70, 75, 80, 85, 90].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => t.changeMinPayout(v)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-bold tabular-nums transition-colors ${
                  t.minPayout === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {v}%
              </button>
            ))}
          </div>
          {/* Adaptive payout chip — volatility scales the minimum the machine
              actually demands before risking a trade (mirrors the dissent cap). */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              data-testid="adaptive-payout-guard"
              title="The machine gates on this — your minimum scaled by live market volatility"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold tabular-nums ${
                (t.volatilityRatio ?? 1) > 1.15
                  ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                  : (t.volatilityRatio ?? 1) < 0.85
                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                    : "border-amber-400/30 bg-amber-400/10 text-amber-300"
              }`}
            >
              adaptive min {t.effectiveMinPayout ?? t.minPayout}% · vol{" "}
              {(t.volatilityRatio ?? 1).toFixed(2)}×
            </span>
          </div>
          <p
            className={`mt-1.5 text-[9px] leading-3.5 ${
              t.payoutPct < (t.effectiveMinPayout ?? t.minPayout)
                ? "font-bold text-rose-400"
                : "text-muted-foreground/70"
            }`}
          >
            Current {t.timeframe.label} payout ~{t.payoutPct}%{" "}
            {t.payoutPct < (t.effectiveMinPayout ?? t.minPayout)
              ? "— below the guard, the machine stays on standby until a better payout or a longer timeframe."
              : "— the machine holds any trade below this minimum."}
          </p>
        </div>

        {/* Strike-ahead spike guard — hold entries during live volatility spikes */}
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <ShieldCheck className="size-3 text-amber-400" />
            Volatility spike guard
          </p>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
            <div>
              <p className="text-xs font-bold">
                {t.spikeGuardEnabled ?? true ? "Hold spikes ahead" : "Spike guard off"}
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                {t.spikeGuardEnabled ?? true
                  ? `Entries are held while live volatility is above ${t.spikeVolThreshold ?? 1.4}× — the machine waits for the spike to settle.`
                  : "The machine may enter during volatility spikes."}
              </p>
            </div>
            <Switch
              data-testid="spike-guard-switch"
              checked={t.spikeGuardEnabled ?? true}
              onCheckedChange={t.toggleSpikeGuard}
              className="shrink-0"
            />
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[1.2, 1.4, 1.6, 1.8, 2].map((v) => (
              <button
                key={v}
                type="button"
                title={`Hold when live volatility spikes above ${v}×`}
                onClick={() => t.changeSpikeVolThreshold(v)}
                className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-bold tabular-nums transition-colors ${
                  (t.spikeVolThreshold ?? 1.4) === v
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {v}×
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
            Strike-ahead protection — a volatility spike right before a would-be
            entry is a low-trust moment, so the machine holds until the market
            settles. Live vol now {(t.volatilityRatio ?? 1).toFixed(2)}×.
          </p>
        </div>

        {/* Win-Rate Booster — adaptive agent weights + realized-band lock +
            loss-streak circuit breaker, all computed from REAL settled trades */}
        <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/[0.03] p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                <Gauge className="size-3" />
                Win-Rate Booster
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                {t.boosterEnabled
                  ? "Adaptive agent weights + realized-band lock + loss-streak breaker are active — every hold is logged."
                  : "OFF — the machine trades any gate-cleared signal without the booster's realized-history protection."}
              </p>
            </div>
            <Switch
              data-testid="booster-switch"
              checked={t.boosterEnabled}
              onCheckedChange={t.toggleBooster}
              className="shrink-0"
            />
          </div>

          {t.boosterEnabled && (
            <>
              <div className="mt-2.5">
                <p className="mb-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  Minimum execution band
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(["low", "medium", "highest"] as BoosterBand[]).map((band) => (
                    <button
                      key={band}
                      type="button"
                      title={`Only execute when consensus reaches the ${BAND_LABEL[band]} band`}
                      onClick={() => t.changeBoosterMinBand(band)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                        t.boosterMinBand === band
                          ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      {BAND_LABEL[band]}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
                  Consensus below this NLP band is held — the machine waits for
                  the next qualifying setup instead of trading weaker boards.
                </p>
              </div>

              {t.boosterContext && (
                <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-md border border-border/60 bg-card/60 px-1.5 py-1.5">
                    <p className="font-mono text-[11px] font-bold tabular-nums text-emerald-300">
                      {t.boosterContext.breaker.consecutiveLosses}
                    </p>
                    <p className="text-[8px] uppercase tracking-wider text-muted-foreground">
                      loss streak
                    </p>
                  </div>
                  <div className="rounded-md border border-border/60 bg-card/60 px-1.5 py-1.5">
                    <p className="font-mono text-[11px] font-bold tabular-nums text-emerald-300">
                      {t.boosterContext.breaker.trips}
                    </p>
                    <p className="text-[8px] uppercase tracking-wider text-muted-foreground">
                      breaker trips
                    </p>
                  </div>
                  <div className="rounded-md border border-border/60 bg-card/60 px-1.5 py-1.5">
                    <p className="font-mono text-[11px] font-bold tabular-nums text-emerald-300">
                      {t.boosterContext.bandStats.filter((b) => b.unlocked).length}/3
                    </p>
                    <p className="text-[8px] uppercase tracking-wider text-muted-foreground">
                      bands proven
                    </p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Telegram NLP Signal — parsed from Telegram channels, filtered
            to the active trade pair + timeframe. Shows live direction with
            emojis. Only visible when a signal has been ingested. */}
        {t.telegramSignal && (
          <div className={`rounded-lg border p-3 ${
            t.telegramSignal.direction === "BUY"
              ? "border-emerald-400/30 bg-emerald-400/[0.04]"
              : "border-red-400/30 bg-red-400/[0.04]"
          }`}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  📡 Telegram Signal
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-sm font-black ${
                    t.telegramSignal.direction === "BUY"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : "bg-red-500/20 text-red-400"
                  }`}>
                    {t.telegramSignal.direction === "BUY" ? "🟢" : "🔴"}{" "}
                    {t.telegramSignal.direction}
                  </span>
                  <span className="text-xs font-bold text-foreground">
                    {t.telegramSignal.asset ?? t.pair}
                  </span>
                  <span className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] font-bold text-muted-foreground">
                    {t.telegramSignal.timeframe ?? "—"}
                  </span>
                </div>
                <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
                  NLP confidence {t.telegramSignal.confidence}% · for {t.pair}{" "}
                  {t.timeframe?.label ?? "—"} · agent vote feeds into dissemble consensus
                </p>
              </div>
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-lg ${
                t.telegramSignal.direction === "BUY"
                  ? "bg-emerald-500/20"
                  : "bg-red-500/20"
              }`}>
                {t.telegramSignal.direction === "BUY" ? "📈" : "📉"}
              </div>
            </div>
          </div>
        )}

        {/* 3 Autonomous Bots — independent real-time display */}
        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            🤖 3 Autonomous Trading Bots
          </p>
          <div className="space-y-2">
            {/* Telegram NLP Bot */}
            {t.botResults?.TELEGRAM_NLP && (
              <div className="flex items-center justify-between rounded-md border border-cyan-500/30 bg-cyan-500/5 px-2 py-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] font-bold text-cyan-400">📡 TELEGRAM_NLP</span>
                  <span className={`inline-flex items-center rounded px-1 py-0.5 text-[8px] font-bold ${
                    t.botResults.TELEGRAM_NLP.direction === "BUY" ? "bg-emerald-500/20 text-emerald-400" :
                    t.botResults.TELEGRAM_NLP.direction === "SELL" ? "bg-red-500/20 text-red-400" :
                    "bg-zinc-500/20 text-zinc-400"
                  }`}>
                    {t.botResults.TELEGRAM_NLP.direction === "BUY" ? "🟢 BUY" :
                     t.botResults.TELEGRAM_NLP.direction === "SELL" ? "🔴 SELL" : "⏸️ HOLD"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[8px] text-muted-foreground">
                  <span>Conf: <span className="font-bold text-foreground">{t.botResults.TELEGRAM_NLP.confidence}%</span></span>
                  <span>Win: <span className={`font-bold ${t.botResults.TELEGRAM_NLP.winRate >= 60 ? "text-emerald-400" : t.botResults.TELEGRAM_NLP.winRate >= 50 ? "text-amber-400" : "text-red-400"}`}>{t.botResults.TELEGRAM_NLP.winRate}%</span></span>
                  <span>{t.botResults.TELEGRAM_NLP.totalTrades} trades</span>
                  <span className={`rounded px-1 py-0.5 text-[7px] font-bold ${t.botResults.TELEGRAM_NLP.gateCleared ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
                    {t.botResults.TELEGRAM_NLP.gateOn ? (t.botResults.TELEGRAM_NLP.gateCleared ? "GATE ✓" : "GATE ✗") : "GATE OFF"}
                  </span>
                  {t.botResults.TELEGRAM_NLP.holdReason && (
                    <span className="max-w-[140px] truncate text-[7px] text-muted-foreground/60" title={t.botResults.TELEGRAM_NLP.holdReason}>
                      {t.botResults.TELEGRAM_NLP.holdReason}
                    </span>
                  )}
                </div>
              </div>
            )}
            {/* Neural Network Bot */}
            {t.botResults?.NEURAL_NETWORK && (
              <div className="flex items-center justify-between rounded-md border border-purple-500/30 bg-purple-500/5 px-2 py-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] font-bold text-purple-400">🧠 NEURAL_NETWORK</span>
                  <span className={`inline-flex items-center rounded px-1 py-0.5 text-[8px] font-bold ${
                    t.botResults.NEURAL_NETWORK.direction === "BUY" ? "bg-emerald-500/20 text-emerald-400" :
                    t.botResults.NEURAL_NETWORK.direction === "SELL" ? "bg-red-500/20 text-red-400" :
                    "bg-zinc-500/20 text-zinc-400"
                  }`}>
                    {t.botResults.NEURAL_NETWORK.direction === "BUY" ? "🟢 BUY" :
                     t.botResults.NEURAL_NETWORK.direction === "SELL" ? "🔴 SELL" : "⏸️ HOLD"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[8px] text-muted-foreground">
                  <span>Conf: <span className="font-bold text-foreground">{t.botResults.NEURAL_NETWORK.confidence}%</span></span>
                  <span>Win: <span className={`font-bold ${t.botResults.NEURAL_NETWORK.winRate >= 60 ? "text-emerald-400" : t.botResults.NEURAL_NETWORK.winRate >= 50 ? "text-amber-400" : "text-red-400"}`}>{t.botResults.NEURAL_NETWORK.winRate}%</span></span>
                  <span>{t.botResults.NEURAL_NETWORK.totalTrades} trades</span>
                  <span className={`rounded px-1 py-0.5 text-[7px] font-bold ${t.botResults.NEURAL_NETWORK.gateCleared ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
                    {t.botResults.NEURAL_NETWORK.gateOn ? (t.botResults.NEURAL_NETWORK.gateCleared ? "GATE ✓" : "GATE ✗") : "GATE OFF"}
                  </span>
                  {t.botResults.NEURAL_NETWORK.holdReason && (
                    <span className="max-w-[140px] truncate text-[7px] text-muted-foreground/60" title={t.botResults.NEURAL_NETWORK.holdReason}>
                      {t.botResults.NEURAL_NETWORK.holdReason}
                    </span>
                  )}
                </div>
              </div>
            )}
            {/* AI Agent Bot */}
            {t.botResults?.AI_AGENT && (
              <div className="flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[9px] font-bold text-amber-400">⚡ AI_AGENT</span>
                  <span className={`inline-flex items-center rounded px-1 py-0.5 text-[8px] font-bold ${
                    t.botResults.AI_AGENT.direction === "BUY" ? "bg-emerald-500/20 text-emerald-400" :
                    t.botResults.AI_AGENT.direction === "SELL" ? "bg-red-500/20 text-red-400" :
                    "bg-zinc-500/20 text-zinc-400"
                  }`}>
                    {t.botResults.AI_AGENT.direction === "BUY" ? "🟢 BUY" :
                     t.botResults.AI_AGENT.direction === "SELL" ? "🔴 SELL" : "⏸️ HOLD"}
                  </span>
                  <span className="rounded bg-zinc-500/20 px-1 py-0.5 text-[7px] font-bold text-zinc-400">
                    {t.scanMode === "dissemble" ? "DISSEMBLE (default)" : "ENSEMBLE"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[8px] text-muted-foreground">
                  <span>Conf: <span className="font-bold text-foreground">{t.botResults.AI_AGENT.confidence}%</span></span>
                  <span>Win: <span className={`font-bold ${t.botResults.AI_AGENT.winRate >= 60 ? "text-emerald-400" : t.botResults.AI_AGENT.winRate >= 50 ? "text-amber-400" : "text-red-400"}`}>{t.botResults.AI_AGENT.winRate}%</span></span>
                  <span>{t.botResults.AI_AGENT.totalTrades} trades</span>
                  <span className={`rounded px-1 py-0.5 text-[7px] font-bold ${t.botResults.AI_AGENT.gateCleared ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
                    {t.botResults.AI_AGENT.gateOn ? (t.botResults.AI_AGENT.gateCleared ? "GATE ✓" : "GATE ✗") : "GATE OFF"}
                  </span>
                  {t.botResults.AI_AGENT.holdReason && (
                    <span className="max-w-[140px] truncate text-[7px] text-muted-foreground/60" title={t.botResults.AI_AGENT.holdReason}>
                      {t.botResults.AI_AGENT.holdReason}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Telegram Channel Manager — add/remove custom Telegram channel URLs */}
        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            📡 Telegram Channels ({t.allTelegramChannels?.length ?? 0} active)
          </p>
          {/* Built-in channels */}
          <div className="mb-2 space-y-1">
            {(t.allTelegramChannels ?? []).slice(0, 8).map((ch) => (
              <div key={ch.id} className="flex items-center gap-1.5 rounded border border-border/40 bg-card/40 px-2 py-1">
                <span className="text-[8px] font-bold text-cyan-400">📡</span>
                <span className="max-w-[140px] truncate text-[8px] font-medium text-foreground">{ch.label}</span>
                <a href={ch.url} target="_blank" rel="noopener noreferrer" className="ml-auto">
                  <ExternalLink className="h-2.5 w-2.5 text-muted-foreground/50 hover:text-cyan-400" />
                </a>
              </div>
            ))}
          </div>
          {/* Custom URL entries */}
          {t.customTgUrls && t.customTgUrls.length > 0 && (
            <div className="mb-2 space-y-1">
              {t.customTgUrls.map((ch) => (
                <div key={ch.id} className="flex items-center gap-1.5 rounded border border-cyan-500/30 bg-cyan-500/5 px-2 py-1">
                  <span className="text-[8px] font-bold text-cyan-400">✨</span>
                  <span className="max-w-[140px] truncate text-[8px] font-medium text-foreground">{ch.label}</span>
                  <a href={ch.url} target="_blank" rel="noopener noreferrer" className="ml-auto">
                    <ExternalLink className="h-2.5 w-2.5 text-muted-foreground/50 hover:text-cyan-400" />
                  </a>
                  <button
                    onClick={() => t.removeCustomTgUrl(ch.id)}
                    className="ml-0.5 rounded p-0.5 text-red-400/60 transition-colors hover:bg-red-500/10 hover:text-red-400"
                    title="Remove channel"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* Add URL input */}
          <TelegramChannelAdd onAdd={t.addCustomTgUrl} />
        </div>

        {/* 17-agent neural consensus — per-agent real-time display */}
        {(t.scanMode === "dissemble" || t.scanMode === "ensemble") && t.agentBoardDisplay.length > 0 && (
          <div className="rounded-lg border border-border/60 bg-card/60 p-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                {t.scanMode === "dissemble" ? "Agent Dissemble" : "Agent Ensemble"} — 17-agent neural consensus
              </p>
              <span className="text-[9px] font-bold uppercase tracking-wider text-violet-400">
                {t.scanMode === "dissemble" ? "default" : "active"}
              </span>
            </div>
            <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
              {t.agentBoardDisplay.map((agent, idx) => {
                const isTop = idx === 0 && agent.vote !== "HOLD";
                const dirColor =
                  agent.vote === "BUY"
                    ? "text-emerald-400"
                    : agent.vote === "SELL"
                      ? "text-rose-400"
                      : "text-muted-foreground";
                const dirEmoji =
                  agent.vote === "BUY" ? "🟢" : agent.vote === "SELL" ? "🔴" : "⏸️";
                const confColor =
                  agent.confidence >= 90
                    ? "text-emerald-400"
                    : agent.confidence >= 75
                      ? "text-amber-400"
                      : "text-muted-foreground";
                const winColor =
                  agent.winRate >= 70
                    ? "text-emerald-400"
                    : agent.winRate >= 55
                      ? "text-amber-400"
                      : "text-rose-400";
                return (
                  <div
                    key={agent.name}
                    className={`flex items-center gap-2 rounded-md px-2 py-1 text-[10px] ${
                      isTop
                        ? "border border-violet-500/30 bg-violet-500/10"
                        : "bg-transparent"
                    }`}
                  >
                    <span className="w-16 shrink-0 truncate font-bold text-foreground">
                      {isTop && "👑 "}{agent.name}
                    </span>
                    <span className={dirColor}>{dirEmoji} {agent.vote}</span>
                    <span className={confColor}>
                      {agent.confidence}%
                    </span>
                    <span className={`ml-auto ${winColor}`}>
                      {agent.winRate}% win ({agent.calls})
                    </span>
                    {isTop && (
                      <span className="shrink-0 rounded bg-violet-500/20 px-1.5 py-0.5 text-[8px] font-extrabold uppercase text-violet-300">
                        TOP
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-[9px] leading-3.5 text-muted-foreground/70">
              Each agent fires on the same candle data. The agent with the
              highest composite (win rate × 0.4 + confidence × 0.6) clears
              both the trade gate and booster gate when ON or OFF.
            </p>
          </div>
        )}

        {/* Sounds & alerts toggle + previews */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
          <div>
            <p className="text-xs font-bold">Sounds &amp; alerts</p>
            <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
              Guard chime, win/loss sounds and guard toasts — when muted, held
              setups only appear in the signal log.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1">
              {[
                { label: "Guard", fn: playGuardAlertSound },
                { label: "Win", fn: playWinSound },
                { label: "Loss", fn: playLossSound },
              ].map((s) => (
                <button
                  key={s.label}
                  type="button"
                  title={`Preview ${s.label.toLowerCase()} sound`}
                  onClick={s.fn}
                  className="rounded-md border border-border px-1.5 py-1 text-[8px] font-extrabold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {s.label}
                </button>
              ))}
            </div>
            <Switch
              checked={t.alertsEnabled}
              onCheckedChange={t.toggleAlerts}
              className="shrink-0"
            />
          </div>
        </div>

        {/* Daily target / stop — pause the bot at a session P&L bound */}
        <div>
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Daily target / stop (0 = off)
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-emerald-400">
                  $
                </span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  placeholder="Target"
                  value={t.dailyTarget > 0 ? t.dailyTarget : ""}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) t.changeDailyTarget(v);
                  }}
                  className="w-full rounded-lg border border-emerald-400/25 bg-card py-2 pr-3 pl-7 text-sm font-bold tabular-nums outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground/50 focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/20"
                />
              </div>
              <p className="mt-1 text-[9px] text-muted-foreground/70">
                pauses the bot at +$target profit
              </p>
            </div>
            <div>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-rose-400">
                  $
                </span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  placeholder="Stop"
                  value={t.dailyStop > 0 ? t.dailyStop : ""}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) t.changeDailyStop(v);
                  }}
                  className="w-full rounded-lg border border-rose-400/25 bg-card py-2 pr-3 pl-7 text-sm font-bold tabular-nums outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground/50 focus:border-rose-400/50 focus:ring-2 focus:ring-rose-400/20"
                />
              </div>
              <p className="mt-1 text-[9px] text-muted-foreground/70">
                pauses the bot at −$stop loss
              </p>
            </div>
          </div>
          <p className="mt-1.5 text-[9px] leading-3.5 text-muted-foreground/70">
            Set either bound and the machine pauses automatically once today's
            session P&L crosses it — Reset today clears the hold.
          </p>
        </div>

        {/* Daily order budget — toggle (default ON, floor 3 → ∞) or unlimited */}
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Daily order budget
            </p>
            <button
              type="button"
              onClick={t.toggleDailyOrderBudget}
              title="ON — hold at the budget floor (3 → ∞); OFF — unlimited orders today"
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider transition-colors ${
                t.dailyOrderBudgetEnabled ?? true
                  ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                  : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {(t.dailyOrderBudgetEnabled ?? true) ? "ON" : "OFF"}
            </button>
          </div>
          {t.dailyOrderBudgetEnabled ?? true ? (
            <>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() => t.changeDailyOrderLimit(t.dailyOrderLimit - 1)}
                  disabled={t.dailyOrderLimit <= MIN_DAILY_ORDER_LIMIT}
                >
                  <Minus className="size-3.5" />
                </Button>
                <div className="relative flex-1">
                  <input
                    type="number"
                    min={MIN_DAILY_ORDER_LIMIT}
                    step={1}
                    value={t.dailyOrderLimit}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) t.changeDailyOrderLimit(v);
                    }}
                    className="w-full rounded-lg border border-border bg-card py-2 pl-3 pr-3 text-center text-sm font-bold tabular-nums outline-none transition-colors focus:border-amber-400/50 focus:ring-2 focus:ring-amber-400/20"
                  />
                </div>
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() => t.changeDailyOrderLimit(t.dailyOrderLimit + 1)}
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
              <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
                Budget floor is 3 — raise it to any higher value (no cap).
              </p>
              <div className="mt-2">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-bold uppercase tracking-wider text-muted-foreground">
                    Orders used today
                  </span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      t.ordersToday >= t.dailyOrderLimit
                        ? "text-rose-400"
                        : "text-emerald-400"
                    }`}
                  >
                    {t.ordersToday} / {t.dailyOrderLimit}
                  </span>
                </div>
                <Progress
                  value={Math.min(100, (t.ordersToday / Math.max(1, t.dailyOrderLimit)) * 100)}
                  className="mt-1 h-1.5 bg-border/40"
                  indicatorClassName={
                    t.ordersToday >= t.dailyOrderLimit
                      ? "bg-rose-500"
                      : "bg-amber-500"
                  }
                />
                <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
                  The machine holds once today&apos;s executions hit the budget —
                  raise it or switch the budget off to keep trading.
                </p>
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-border/60 bg-card/60 px-3 py-2.5">
              <p className="text-xs font-bold text-emerald-300">Unlimited today</p>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                Budget off — no executions are blocked. {t.ordersToday} orders
                placed today.
              </p>
            </div>
          )}
        </div>

        {/* Manual trade entry — asset, timeframe and amount for the next entry */}
        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Manual trade entry
          </p>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5">
            <span className="size-1.5 rounded-full bg-amber-400" />
            <span className="text-xs font-extrabold tracking-wide">{t.pair ?? TRADE_PAIR}</span>
            {/* The config label mirrors the pair id today — render it only when it
                differs, so the row never reads the same name twice. */}
            {getPairConfig(t.pair ?? TRADE_PAIR).label !== (t.pair ?? TRADE_PAIR) && (
              <span className="ml-auto text-[9px] text-muted-foreground">{getPairConfig(t.pair ?? TRADE_PAIR).label}</span>
            )}
          </div>
          <div className="mt-2">
            <p className="mb-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Expiry
            </p>
            <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.id}
                  type="button"
                  aria-label={`Manual expiry ${tf.label}`}
                  onClick={() => t.changeTimeframe(tf.id)}
                  className={`flex-1 rounded-md px-1 py-1.5 text-[10px] font-bold tracking-wide transition-colors ${
                    t.timeframeId === tf.id
                      ? "bg-amber-500/15 text-amber-300"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Amount
            </p>
            <button
              type="button"
              onClick={() => t.changeRiskAmount(Math.max(1, t.riskAmount - 1))}
              className="rounded-md border border-border px-2 py-1 text-xs font-bold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              −
            </button>
            <span className="rounded-md border border-border bg-background px-2.5 py-1 font-mono text-xs font-bold tabular-nums">
              ${t.riskAmount.toFixed(0)}
            </span>
            <button
              type="button"
              onClick={() => t.changeRiskAmount(t.riskAmount + 1)}
              className="rounded-md border border-border px-2 py-1 text-xs font-bold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              +
            </button>
            <span className="ml-auto text-[9px] text-muted-foreground">min $1</span>
          </div>
        </div>

        {/* Subscriber live trade limit — shown only when the feed is "live" */}
        {(() => {
          if (t.feedMode !== "live" || !myAccess?.subscriber) return null;
          const sub = myAccess.subscriber as Record<string, unknown>;
          if (typeof sub.liveTradeLimitPerDay !== "number") return null;
          const limit = sub.liveTradeLimitPerDay as number;
          const used = (sub.liveTradesUsedToday as number) ?? 0;
          return (
            <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2.5">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-bold">
                  <ShieldCheck className="size-3.5 text-amber-400" />
                  Live feed trade limit
                </p>
                <span
                  className={`font-mono text-xs font-bold tabular-nums ${
                    used >= limit ? "text-rose-400" : "text-emerald-400"
                  }`}
                >
                  {used} / {limit}
                </span>
              </div>
              <p className="mt-0.5 text-[9px] leading-3.5 text-muted-foreground/70">
                Simulated and demo feeds are unlimited. Contact the operator to increase your live limit.
              </p>
            </div>
          );
        })()}

        {/* Buy / Sell — the machine physically clicks these in manual mode */}
        <div className="grid grid-cols-2 gap-2">
          <button
            ref={(el) => {
              t.registerBuyBtn(el);
            }}
            type="button"
            data-direction="BUY"
            disabled={!canTrade}
            onClick={() => t.placeTrade("BUY")}
            className="group rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-600 py-3.5 text-sm font-extrabold uppercase tracking-wider text-white shadow-lg shadow-emerald-500/20 transition-all hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-30 disabled:shadow-none"
          >
            <span className="flex items-center justify-center gap-1.5">
              <ArrowUpRight className="size-4" /> Buy Up
            </span>
            <span className="mt-0.5 block text-[10px] font-semibold normal-case opacity-80">
              +{t.payoutPct}% if {t.pair ?? TRADE_PAIR} rises
            </span>
          </button>
          <button
            ref={(el) => {
              t.registerSellBtn(el);
            }}
            type="button"
            data-direction="SELL"
            disabled={!canTrade}
            onClick={() => t.placeTrade("SELL")}
            className="group rounded-xl bg-gradient-to-b from-rose-500 to-rose-600 py-3.5 text-sm font-extrabold uppercase tracking-wider text-white shadow-lg shadow-rose-500/20 transition-all hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-30 disabled:shadow-none"
          >
            <span className="flex items-center justify-center gap-1.5">
              <ArrowDownRight className="size-4" /> Sell Down
            </span>
            <span className="mt-0.5 block text-[10px] font-semibold normal-case opacity-80">
              +{t.payoutPct}% if {t.pair ?? TRADE_PAIR} falls
            </span>
          </button>
        </div>
        <p className="text-center text-[11px] text-muted-foreground">
          {t.mode === "manual"
            ? "Manual mode: the machine executes with automated physical clicks on BUY/SELL — one trade at a time."
            : "Auto mode: the machine executes with automated non-physical clicks — direct programmatic execution, one trade at a time."}
        </p>

        {/* Open trade banner */}
        <AnimatePresence>
          {t.openTrade && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="rounded-xl border border-sky-400/30 bg-sky-400/5 p-3"
            >
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-sky-300">
                  <Activity className="size-3.5 animate-pulse" />
                  Trade open
                </p>
                <p className="font-mono text-xs font-bold tabular-nums text-sky-300">
                  {formatCountdown(t.openTrade.settleAt - t.now)}
                </p>
              </div>
              <div className="mt-2 flex items-center justify-between text-sm">
                <span className="flex items-center gap-1.5 font-bold">
                  {t.openTrade.direction === "BUY" ? (
                    <ArrowUpRight className="size-4 text-emerald-400" />
                  ) : (
                    <ArrowDownRight className="size-4 text-rose-400" />
                  )}
                  {t.openTrade.direction} {t.openTrade.pair}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  ${t.openTrade.amount.toFixed(2)} · {t.timeframe.label} ·{" "}
                  {t.openTrade.confidence}%
                </span>
              </div>
              <Progress
                value={openProgress * 100}
                className="mt-2 h-1.5 bg-sky-400/15"
                indicatorClassName="bg-sky-400"
              />
              {/* One-click trade-through — the active trade's exact ticket + the
                  broker cabinet in one click. The broker side only moves when
                  this ticket is confirmed inside the cabinet. */}
              <button
                type="button"
                data-testid="one-click-trade-through"
                onClick={handleTradeThrough}
                title={`Open the ${brokerLabel} cabinet with this exact ${t.openTrade.direction} ${t.openTrade.pair} ticket for one-click confirmation`}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-amber-300 transition-colors hover:border-amber-400/60 hover:bg-amber-400/20 active:scale-[0.98]"
              >
                One-click to {brokerLabel}
                <ExternalLink className="size-3" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Last result */}
        <AnimatePresence>
          {t.lastResult && !t.openTrade && (
            <motion.div
              key={t.lastResult.at}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              className={`rounded-xl border p-3 text-center ${
                t.lastResult.won
                  ? "border-emerald-400/30 bg-emerald-400/10"
                  : "border-rose-400/30 bg-rose-400/10"
              }`}
            >
              <p
                className={`text-lg font-extrabold tabular-nums ${
                  t.lastResult.won ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {t.lastResult.won ? "WIN" : "LOSS"} ·{" "}
                {formatUsd(t.lastResult.profit, { sign: true })}
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {t.lastResult.direction} {t.lastResult.pair} · $
                {t.lastResult.amount.toFixed(2)} ·{" "}
                {clockTime(t.lastResult.at)}
              </p>
              {/* Confirmation-only settlement — the ledger settled instantly,
                  but the broker leg only moves when the same ticket is
                  confirmed inside the cabinet. */}
              <div className="mt-2 rounded-lg border border-sky-400/20 bg-sky-400/5 px-2 py-1.5 text-left text-[9px] leading-3.5 text-muted-foreground">
                <span className="font-extrabold uppercase tracking-wider text-sky-300">
                  Ledger settled · terminal-only
                </span>{" "}
                — the {brokerLabel} balance updates only when you confirm this
                ticket in its cabinet.
              </div>
              <button
                type="button"
                data-testid="settlement-confirm-cabinet"
                onClick={() =>
                  window.open(brokerMeta.portalUrl, "_blank", "noopener,noreferrer")
                }
                title={`Open the ${brokerLabel} cabinet to confirm the settled trade and match your real balance`}
                className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Open {brokerLabel} cabinet &amp; confirm
                <ExternalLink className="size-3" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Live trade-through — the exact broker ticket for every execution,
            routed to the selected broker's cabinet for confirmation */}
        <TradeThroughPanel t={t} />

        {/* Feed-mode gate explanation — why the buttons are held on standby */}
        {feedGateError && (
          <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-[11px] leading-5 text-amber-300">
            <span className="mr-1 inline-flex size-1.5 translate-y-[-1px] rounded-full bg-amber-400" />
            {feedGateError} The machine stays on standby until the gate clears.
          </div>
        )}

        <p className="text-center text-[10px] leading-4 text-muted-foreground/70">
          {t.feedMode === "live" || t.feedMode === "demo"
            ? "Real-time gold feed — outcomes follow genuine market movement. Binary options carry high risk; demo results never guarantee future outcomes."
            : "Demo environment with a simulated feed. Binary options carry high risk — past demo results never guarantee future outcomes."}
        </p>
      </CardContent>
    </Card>
  );
}
