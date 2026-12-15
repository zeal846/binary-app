import { TickerTape } from "@/components/dashboard/TickerTape";
import { isUsableLink,
  useBrokerFunding,
} from "@/hooks/use-broker-funding";
import { BrokerLinkChips } from "@/components/brokers/BrokerLinkChips";
import { BalanceBridgePanel } from "@/components/dashboard/BalanceBridgePanel";
import { BalanceBridgeStatusBar } from "@/components/dashboard/BalanceBridgeStatusBar";
import { OverlayScriptPanel } from "@/components/dashboard/OverlayScriptPanel";
import { EaBridgePanel } from "@/components/dashboard/EaBridgePanel";
import { HeadwayBridgePanel } from "@/components/dashboard/HeadwayBridgePanel";
import { PairSelector } from "@/components/dashboard/PairSelector";
import { BrokerBalanceCards } from "@/components/dashboard/BrokerBalanceCards";
import { Kbd } from "@/components/ui/kbd";
import { resolveFeedState } from "./shared";
import { BROKERS, TRADE_PAIR } from "@/convex/lib/constants";
import { api } from "@/convex/_generated/api";
import { useBalanceSyncShortcut } from "@/hooks/use-balance-sync-shortcut";
import { useSettleReanchorReminder } from "@/hooks/use-settle-reanchor-reminder";
import { useStaleBalanceAlert } from "@/hooks/use-stale-balance-alert";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatCountdown, formatPrice, formatUsd } from "@/lib/trading-utils";
import { round2, sessionPnlLine } from "@/lib/terminal-stats";
import { useQuery } from "convex/react";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  ArrowUpRight,
  Check,
  Cpu,
  ExternalLink,
  Pencil,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Live account strip — real-time market feed + demo/live balances together
// ---------------------------------------------------------------------------

/** Human label for the source that last matched the ledger to the broker. */
const SYNC_SOURCE_LABEL: Record<string, string> = {
  web: "terminal",
  mobile: "mobile app",
  api: "API",
  manual: "manual match",
};

/**
 * A ledger that hasn't been re-matched to the real broker balance for this
 * long is flagged STALE. No broker exposes a balance API, so the terminal
 * heartbeats: the card counts up the seconds since the last match live, and
 * once it crosses this threshold it pulses an amber "re-anchor · S" nudge
 * — the automated seam that keeps the ledger honest without any API.
 */
const STALE_SYNC_MS = 365 * 24 * 60 * 60 * 1000; // 365 days — permanent once synced

function timeAgo(ts: number): string {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function BalanceCard({
  label,
  value,
  active,
  tone,
  onReset,
  onSync,
  low,
  brokerLabel = "broker",
  connected = false,
  onOpenCabinet,
  mark = 0,
  position = null,
  syncedAt = null,
  syncedFrom = null,
  settledSinceSync = 0,
  stale = false,
}: {
  label: string;
  value: number | null;
  active: boolean;
  tone: "up" | "down";
  onReset?: () => void;
  onSync?: (value: number) => void;
  low?: boolean;
  brokerLabel?: string;
  /** Broker is connected — surfaces the one-click "sync from broker" chip. */
  connected?: boolean;
  /** Opens the broker cabinet in a new tab (for balance matching). */
  onOpenCabinet?: () => void;
  /** Floating value to fold in while an open position is marked to the live price. */
  mark?: number;
  /** Live open-position strip: strike vs current price + in/out of the money. */
  position?: {
    direction: "BUY" | "SELL";
    entry: number | null;
    current: number | null;
    inTheMoney: boolean | null;
    floating: number;
  } | null;
  /** When the ledger was last matched to the real broker balance. */
  syncedAt?: number | null;
  /** Where that match came from: web | mobile | api | manual. */
  syncedFrom?: string | null;
  /** Settled trades since that match — drives the re-anchor nudge. */
  settledSinceSync?: number;
  /** Ledger not re-matched for a while — pulses a re-anchor heartbeat. */
  stale?: boolean;
}) {
  const up = tone === "up";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const syncSourceLabel = syncedFrom
    ? (SYNC_SOURCE_LABEL[syncedFrom] ?? syncedFrom)
    : "ledger";
  // The balance card marks the ledger to the live price while a position is
  // open on this account: stake + projected payout float when in the money.
  const shown =
    value != null && mark > 0 ? round2(value + mark) : value;
  // Open the inline sync editor pre-filled with the last known balance.
  const startSync = () => {
    setDraft(value != null ? String(value) : "");
    setEditing(true);
  };
  return (
    <div
      className={`relative min-w-0 rounded-xl border p-3.5 transition-colors ${
        low
          ? "border-rose-400/50 bg-rose-400/[0.08]"
          : active
            ? up
              ? "border-emerald-400/40 bg-emerald-400/[0.07]"
              : "border-rose-400/40 bg-rose-400/[0.07]"
            : "border-border/70 bg-card/70"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <p
          className={`text-[10px] font-extrabold uppercase tracking-wider ${
            low ? "text-rose-400" : up ? "text-emerald-400" : "text-rose-400"
          }`}
        >
          {label}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {onSync && !editing && (
            <button
              type="button"
              data-balance-sync={label.toLowerCase()}
              title={`Match ${brokerLabel} cabinet balance`}
              onClick={startSync}
              className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Pencil className="size-3" />
            </button>
          )}
          {onReset && !editing && (
            <button
              type="button"
              title="Reset demo balance"
              onClick={onReset}
              className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <RotateCcw className="size-3" />
            </button>
          )}
        </div>
      </div>
      {editing && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const n = Math.round(Number(draft) * 100) / 100;
            if (Number.isFinite(n) && n >= 0.01) onSync?.(n);
            setEditing(false);
          }}
          className="mt-2 flex items-center gap-1.5"
        >
          <input
            autoFocus
            type="number"
            step="0.01"
            min="0"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Broker balance"
            className="w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs tabular-nums outline-none focus:border-ring"
          />
          <button
            type="submit"
            title="Save balance"
            className="shrink-0 rounded-md border border-emerald-400/30 bg-emerald-400/10 p-1 text-emerald-300 transition-colors hover:bg-emerald-400/20"
          >
            <Check className="size-3" />
          </button>
        </form>
      )}
      <AnimatePresence mode="popLayout">
        <motion.p
          key={shown ?? "pending"}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.25 }}
          className="mt-1 truncate text-xl font-extrabold tabular-nums"
        >
          {shown != null ? formatUsd(shown) : "—"}
        </motion.p>
      </AnimatePresence>
      <p
        className={`mt-0.5 text-[9px] uppercase tracking-wider ${
          low
            ? "font-extrabold text-rose-400"
            : position
              ? "text-emerald-400/80"
              : "text-muted-foreground/70"
        }`}
      >
        {low
          ? "low balance — below risk amount"
          : position
            ? "open position · marked to live price"
            : active
              ? `trading this ${label.toLowerCase()} account`
              : "ledger balance · set to match broker"}
      </p>
      {position && (
        <div
          className={`mt-1.5 flex items-center justify-between gap-1.5 rounded-md border px-1.5 py-1 ${
            position.inTheMoney === true
              ? "border-emerald-400/30 bg-emerald-400/10"
              : position.inTheMoney === false
                ? "border-rose-400/30 bg-rose-400/10"
                : "border-border/70 bg-card/60"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1 truncate text-[9px] font-extrabold uppercase tracking-wider">
            <span
              className={
                position.inTheMoney === true
                  ? "text-emerald-300"
                  : position.inTheMoney === false
                    ? "text-rose-300"
                    : "text-muted-foreground"
              }
            >
              {position.direction}
            </span>
            <span className="truncate tabular-nums text-muted-foreground">
              {position.entry != null
                ? `${formatPrice(position.entry)} → ${
                    position.current != null ? formatPrice(position.current) : "…"
                  }`
                : "— → …"}
            </span>
          </span>
          <span className="shrink-0 text-[9px] font-extrabold uppercase tabular-nums">
            {position.inTheMoney === true ? (
              <span className="text-emerald-300">
                IN · +{formatUsd(position.floating)}
              </span>
            ) : position.inTheMoney === false ? (
              <span className="text-rose-300">OUT</span>
            ) : (
              <span className="text-muted-foreground">mark…</span>
            )}
          </span>
        </div>
      )}
      {syncedAt != null && (
        <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[9px]">
          <span
            title={`Ledger matched to the ${brokerLabel} balance via ${syncSourceLabel}`}
            className="flex min-w-0 items-center gap-1 font-semibold text-emerald-300/90"
          >
            <Check className="size-2.5 shrink-0" />
            <span className="truncate">
              matched via {syncSourceLabel} · {timeAgo(syncedAt)}
            </span>
          </span>
          {settledSinceSync > 0 ? (
            <span
              title="Trades settled since you last matched the broker balance — press S to re-anchor to the real value"
              className="shrink-0 font-extrabold uppercase tracking-wider text-amber-300"
            >
              +{settledSinceSync} since
            </span>
          ) : stale ? (
            <span
              title="The ledger hasn't been re-matched to your broker balance in a while — press S to re-anchor to the real value"
              className="flex shrink-0 animate-pulse items-center gap-1 font-extrabold uppercase tracking-wider text-amber-300"
            >
              <AlertTriangle className="size-2.5" />
              re-anchor · S
            </span>
          ) : (
            <span className="shrink-0 font-bold uppercase tracking-wider text-muted-foreground/50">
              auto-track
            </span>
          )}
        </div>
      )}
      {!syncedAt && !editing && (
        <p className="mt-1.5 flex items-center gap-1 text-[9px] font-semibold text-amber-300/80">
          <AlertTriangle className="size-2.5 shrink-0" />
          <span className="truncate">
            not matched to {brokerLabel} yet — ✏️ or S with your real balance
          </span>
        </p>
      )}
      {onSync && onOpenCabinet && !editing && (
        <button
          type="button"
          disabled={!connected}
          onClick={() => {
            if (!connected) return;
            onOpenCabinet();
            startSync();
          }}
          title={
            connected
              ? "Open the cabinet and match your balance — the ledger starts where you set it"
              : `Connect ${brokerLabel} first to sync your balance`
          }
          className={`mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[9px] font-extrabold uppercase tracking-widest transition-colors ${
            connected
              ? "border-amber-400/20 bg-amber-400/5 text-amber-300 hover:bg-amber-400/10"
              : "cursor-not-allowed border-border/60 bg-card/40 text-muted-foreground/40"
          }`}
        >
          <ArrowLeftRight className="size-3" /> Sync from broker
        </button>
      )}
    </div>
  );
}

export function AccountStrip({ t }: { t: TradingTerminal }) {
  const last = t.candles[t.candles.length - 1];
  const prev = t.candles[t.candles.length - 2] ?? last;
  const price = last?.close ?? 0;
  const change = price - (prev?.close ?? price);
  const changePct = prev?.close ? (change / prev.close) * 100 : 0;
  const up = change >= 0;
  const countdown = t.openTrade ? t.openTrade.settleAt - t.now : t.cycleAt - t.now;
  const countdownLabel = t.openTrade ? "Settlement in" : "Next analysis in";

  const demo = t.accounts.find(
    (a) => a.broker === t.broker && a.accountType === "demo",
  );
  const live = t.accounts.find(
    (a) => a.broker === t.broker && a.accountType === "live",
  );

  // Trades settled on an account since its ledger was last matched to the
  // real broker balance — when > 0 the balance card nudges a re-anchor (S).
  const settledSinceSync = (
    acc: (typeof t.accounts)[number] | undefined,
  ) => {
    if (!acc?.syncedAt) return 0;
    return t.trades.filter(
      (tr) =>
        String(tr.accountId) === String(acc._id) &&
        tr.status !== "open" &&
        tr.status !== "void" &&
        tr.closedAt != null &&
        tr.closedAt > acc.syncedAt!,
    ).length;
  };

  // Marked-to-market while a position is open: the account that holds the
  // open trade shows its ledger folded with the floating stake + payout when
  // the live price is in the money, and the strip tracks strike vs price.
  const openPos =
    t.openTrade && t.openTrade.entryPrice != null
      ? {
          direction: t.openTrade.direction,
          entry: t.openTrade.entryPrice,
          amount: t.openTrade.amount,
          payout: t.openTrade.payoutPct,
          current: last?.close ?? null,
        }
      : null;
  const posInTheMoney = (pos: NonNullable<typeof openPos>) => {
    if (pos?.entry == null || pos?.current == null) return null;
    return pos.direction === "BUY"
      ? pos.current > pos.entry
      : pos.current < pos.entry;
  };
  const posFloating = (
    pos: NonNullable<typeof openPos>,
    inMoney: boolean | null,
  ) => (inMoney === true ? pos.amount + round2((pos.amount * pos.payout) / 100) : 0);
  const positionFor = (accountType: string) => {
    if (!openPos || t.openTrade?.accountType !== accountType) return null;
    const inTheMoney = posInTheMoney(openPos);
    return {
      ...openPos,
      inTheMoney,
      floating: posFloating(openPos, inTheMoney),
    };
  };
  const demoPosition = positionFor("demo");
  const livePosition = positionFor("live");

  // mini sparkline of recent closes
  const closes = t.candles.slice(-28).map((c) => c.close);
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const span = hi - lo || 1;
  const pts = closes
    .map((v, i) => {
      const px = (i / Math.max(1, closes.length - 1)) * 150 + 4;
      const py = 22 - ((v - lo) / span) * 20 - 2;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");

  const realTimeFeed =
    t.feedMode === "live" || t.feedMode === "demo";
  const feedAge =
    realTimeFeed && t.liveFeedStatus?.at
      ? Math.max(0, Math.round((t.now - t.liveFeedStatus.at) / 1000))
      : 0;
  // Real-time demo/simulated truth — LIVE FEED / DEMO FEED / SIMULATED FEED,
  // shared with the chart badge. DEMO appears automatically the moment the
  // terminal demo balance matches the connected broker (S), no reload, and
  // the matched age below ticks live with the 200ms `now` heartbeat.
  const feedState = resolveFeedState(t);
  const demoSyncAge = t.selectedAccount?.syncedAt
    ? Math.max(0, Math.round((t.now - t.selectedAccount.syncedAt) / 1000))
    : 0;
  // Broker currently selected in the terminal — funding links target its cabinet.
  const brokerMeta = BROKERS.find((b) => b.id === t.broker) ?? BROKERS[0];
  // Is the selected broker connected? Drives the "sync from broker" chips.
  const connections = useQuery(api.brokers.catalog) ?? [];
  const brokerConnected =
    connections.find((c) => c.id === t.broker)?.status === "connected";
  const openCabinet = () =>
    window.open(brokerMeta.portalUrl, "_blank", "noopener,noreferrer");
  // "S" opens the balance-sync editor for the active account from anywhere.
  useBalanceSyncShortcut(t.accountType === "live" ? "live" : "demo");
  // One-time toast when any demo/live ledger crosses the 10-min stale mark.
  useStaleBalanceAlert(t.accounts, t.now, t.alertsEnabled);
  // One reminder per newly-settled trade — the ledger moved, so re-anchor the
  // active broker balance (S) to keep the terminal in step with the cabinet.
  useSettleReanchorReminder(t.trades, t.accounts, t.alertsEnabled);
  // One-time per-session reachability sweep → auto-fixed funding URLs.
  const funding = useBrokerFunding();
  // Funding-link verification state for the selected broker.
  const fundRow = funding.validation?.find((r) => r.id === t.broker);
  const fundStates = (fundRow?.links ?? []).filter((l) => l.kind !== "portal");
  const fundingHealthy =
    fundStates.length > 0 && fundStates.every((l) => isUsableLink(l.state));
  const fundingFallback =
    fundStates.length > 0 && fundStates.some((l) => !isUsableLink(l.state));

  // Mode-dependent balance display logic
  //   · DEMO feed → only demo balance card (0 default)
  //   · LIVE feed → only live balance card (0 default)
  //   · SIMULATED feed → only demo balance card (50000 default, overridable via S)
  const isSimulated = t.feedMode === "simulated";
  const isDemo = t.feedMode === "demo";
  const isLive = t.feedMode === "live";
  const demoVisible = isDemo || isSimulated;
  const liveVisible = isLive;
  // Mode‑dependent default balances (requirements: DEMO→0, LIVE→0, SIMULATED→50000)
  const demoDefaultBalance = isSimulated ? 50000 : 0;
  const liveDefaultBalance = 0;

  return (
    <div className="mx-auto max-w-[1600px] px-4 pt-4">
      <TickerTape t={t} />

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
        {/* Live market feed */}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border border-border/70 bg-card/70 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex size-2.5 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              <span className="relative inline-flex size-2.5 rounded-full bg-emerald-400" />
            </span>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
                Live market feed · {t.pair ?? TRADE_PAIR}
                <PairSelector t={t} />
                <span className="flex items-center rounded-md border border-border bg-card p-0.5">
                  {(["simulated", "demo", "live"] as const).map((fm) => (
                    <button
                      key={fm}
                      type="button"
                      onClick={() => t.setFeedMode(fm)}
                      title={
                        fm === "live"
                          ? "Stream real XAU/USD gold prices on the live account (server polled)"
                          : fm === "demo"
                            ? "Stream real XAU/USD gold prices on the matched demo account — auto-engages the moment the demo balance syncs (S)"
                            : "Offline deterministic feed — demo mode before the demo balance is matched"
                      }
                      className={`rounded px-1.5 py-px text-[8px] font-extrabold uppercase tracking-wider transition-colors ${
                        t.feedMode === fm
                          ? fm === "live"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : fm === "demo"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-amber-500/15 text-amber-300"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      {fm}
                    </button>
                  ))}
                </span>
                {/* Truth badge — LIVE / DEMO / SIMULATED. It auto-flips to
                    DEMO the moment the demo balance matches the connected
                    broker — the feed never fakes a state. */}
                <span
                  data-testid="feed-truth-badge"
                  title={feedState.hint}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${feedState.tone}`}
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      feedState.key === "live"
                        ? "animate-pulse bg-emerald-400"
                        : feedState.key === "demo"
                          ? "animate-pulse bg-sky-400"
                          : feedState.key === "liveUnsynced" ||
                              feedState.key === "liveUnmatched"
                            ? "animate-pulse bg-amber-400"
                            : "bg-amber-400"
                    }`}
                  />
                  {feedState.label}
                </span>
              </p>
              <AnimatePresence mode="popLayout">
                <motion.p
                  key={price}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.2 }}
                  className="text-2xl font-extrabold leading-tight tabular-nums"
                >
                  {formatPrice(price)}
                </motion.p>
              </AnimatePresence>
              <p
                className={`flex items-center gap-0.5 text-[11px] font-semibold tabular-nums ${
                  up ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {up ? (
                  <ArrowUpRight className="size-3.5" />
                ) : (
                  <ArrowDownRight className="size-3.5" />
                )}
                {up ? "+" : ""}
                {change.toFixed(2)} ({up ? "+" : ""}
                {changePct.toFixed(2)}%) this candle
              </p>
              {/* Real demo / simulated — dynamic lines that tick with the
                  terminal heartbeat. DEMO only ever shows after the terminal
                  demo balance has been matched to the connected broker; the
                  age counts up live so the feed reads as real, not mocked. */}
              {feedState.key === "demo" && (
                <p className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-sky-300">
                  <ArrowLeftRight className="size-3" />
                  Real demo — matched to {brokerMeta.label} demo balance ·{" "}
                  {demoSyncAge}s ago · settlements hit the real ledger
                </p>
              )}
              {feedState.key === "simulated" && (
                <p className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-amber-300">
                  <AlertTriangle className="size-3" />
                  Local demo only — sync the demo balance to {brokerMeta.label}{" "}
                  (S) to switch to the real DEMO feed
                </p>
              )}
              {(feedState.key === "liveUnsynced" ||
                feedState.key === "liveUnmatched") && (
                <p className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-amber-300">
                  <AlertTriangle className="size-3" />
                  Live mode — match the live balance to {brokerMeta.label} (S){" "}
                  before any trade executes on the broker layer
                </p>
              )}
              {realTimeFeed && (
                <p
                  className={`mt-0.5 flex items-center gap-1 text-[10px] font-semibold ${
                    t.liveFeedStatus?.ok ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {t.liveFeedStatus?.ok ? (
                    <>
                      <Activity className="size-3 animate-pulse" />
                      Streaming real{" "}
                      {t.liveFeedStatus.source === "yahoo"
                        ? "XAU/USD futures"
                        : "XAU spot"}{" "}
                      · updated {feedAge}s ago
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3" />
                      {t.feedMode === "demo" ? "Demo" : "Live"} feed{" "}
                      {t.liveFeedStatus?.error ?? "unavailable"} — holding
                      last price
                    </>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <svg viewBox="0 0 158 22" className="h-7 w-40 text-emerald-400/70">
              <polyline
                points={pts}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {countdownLabel}
              </p>
              <p className="font-mono text-sm font-extrabold tabular-nums">
                {formatCountdown(countdown)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Payout
              </p>
              <p className="font-mono text-sm font-extrabold tabular-nums text-amber-300">
                ~{t.payoutPct}%
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Brain
              </p>
              <p
                className={`flex items-center justify-end gap-1 text-sm font-extrabold ${
                  t.liveEnabled ? "text-emerald-400" : "text-muted-foreground"
                }`}
              >
                <Cpu className={`size-3.5 ${t.liveEnabled ? "animate-pulse" : ""}`} />
                {t.liveEnabled ? "LIVE" : "LOCAL"}
              </p>
            </div>
          </div>
        </div>

        {/* Balance display is mode-dependent:
              · DEMO feed → only demo balance card (0 default)
              · LIVE feed → only live balance card (0 default)
              · SIMULATED feed → only demo balance card (50000 default, overridable via S) */}
        <div className="flex min-w-[240px] flex-col gap-3">
          {(demo || live) && (
            <p
              title={
                isDemo
                  ? "Demo mode — sync the demo balance to the connected broker (S) to switch to the real DEMO feed"
                  : isLive
                    ? "Live mode — sync the live balance to the connected broker (S) before any trade executes"
                    : "SIMULATED mode — demo balance is 50000 by default, sync via (S) to override"
              }
              className="flex items-center justify-center gap-1 text-center text-[9px] text-muted-foreground/50"
            >
              <span className="font-bold text-muted-foreground/70">
                {brokerMeta.label}
              </span>
              <span>· {
                isDemo ? "demo" : isLive ? "live" : "simulated"
              }· sync active balance — press</span>
              <Kbd className="h-4 min-w-4 px-1 text-[8px]">S</Kbd>
            </p>
          )}
          {demoVisible && (
            <BalanceCard
              label="Demo"
              value={demoVisible ? (demo?.balance ?? demoDefaultBalance) : null}
              active={t.accountType === "demo" && demoVisible}
              tone="up"
              low={demoVisible && demo?.balance != null && demo.balance < t.riskAmount}
              onReset={t.accountType === "demo" && demoVisible ? t.resetBalance : undefined}
              onSync={demoVisible && demo ? (v) => t.setAccountBalance(demo._id, v) : undefined}
              brokerLabel={brokerMeta.label}
              connected={brokerConnected}
              onOpenCabinet={openCabinet}
              mark={demoPosition?.floating ?? 0}
              position={demoPosition}
              syncedAt={demo?.syncedAt ?? null}
              syncedFrom={demo?.syncedFrom ?? null}
              settledSinceSync={settledSinceSync(demo)}
              stale={demo?.syncedAt != null && t.now - demo.syncedAt > STALE_SYNC_MS}
            />
          )}
          {liveVisible && (
            <BalanceCard
              label="Live"
              value={liveVisible ? (live?.balance ?? liveDefaultBalance) : null}
              active={t.accountType === "live" && liveVisible}
              tone="down"
              low={liveVisible && live?.balance != null && live.balance < t.riskAmount}
              onSync={liveVisible && live ? (v) => t.setAccountBalance(live._id, v) : undefined}
              brokerLabel={brokerMeta.label}
              connected={brokerConnected}
              onOpenCabinet={openCabinet}
              mark={livePosition?.floating ?? 0}
              position={livePosition}
              syncedAt={live?.syncedAt ?? null}
              syncedFrom={live?.syncedFrom ?? null}
              settledSinceSync={settledSinceSync(live)}
              stale={live?.syncedAt != null && t.now - live.syncedAt > STALE_SYNC_MS}
            />
          )}

          {/* Funding — opens the active broker's cabinet funding pages directly */}
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
              Funding · {brokerMeta.label}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                title={
                  funding.status === "validating"
                    ? "Checking every broker's cabinet links…"
                    : funding.status === "error"
                      ? "Link check failed — using configured URLs."
                      : fundingFallback
                        ? "Some funding links fell back to the cabinet root."
                        : fundingHealthy
                          ? "Funding links verified."
                          : "Funding links not checked yet."
                }
                className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${
                  funding.status === "validating"
                    ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                    : funding.status === "error"
                      ? "border-border bg-card text-muted-foreground"
                      : fundingFallback
                        ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                        : fundingHealthy
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-border bg-card text-muted-foreground"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    funding.status === "validating"
                      ? "animate-pulse bg-amber-400"
                      : funding.status === "error"
                        ? "bg-zinc-500"
                        : fundingFallback
                          ? "bg-amber-400"
                          : fundingHealthy
                            ? "bg-emerald-400"
                            : "bg-zinc-500"
                  }`}
                />
                {funding.status === "validating"
                  ? "Verifying"
                  : funding.status === "error"
                    ? "Unknown"
                    : fundingFallback
                      ? "Fallback"
                      : fundingHealthy
                        ? "Links OK"
                        : "Unchecked"}
              </span>
              <button
                type="button"
                onClick={funding.refresh}
                title="Re-verify funding links"
                disabled={funding.status === "validating"}
                className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw
                  className={`size-3 ${
                    funding.status === "validating" ? "animate-spin" : ""
                  }`}
                />
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <a
              href={funding.resolveDeposit(t.broker)}
              target="_blank"
              rel="noopener noreferrer"
              title={`Deposit on ${brokerMeta.label} (${brokerMeta.domain})`}
              className="group flex items-center justify-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2 py-2 text-[10px] font-extrabold uppercase tracking-widest text-emerald-300 transition-all hover:border-emerald-400/60 hover:bg-emerald-400/20 hover:shadow-[0_0_20px_-6px] hover:shadow-emerald-400/50 active:scale-[0.98]"
            >
              <ArrowDownToLine className="size-3.5 transition-transform group-hover:translate-y-0.5" />
              Deposit
              <ExternalLink className="size-3 text-emerald-400/60" />
            </a>
            <a
              href={funding.resolveWithdraw(t.broker)}
              target="_blank"
              rel="noopener noreferrer"
              title={`Withdraw from ${brokerMeta.label} (${brokerMeta.domain})`}
              className="group flex items-center justify-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2 py-2 text-[10px] font-extrabold uppercase tracking-widest text-amber-300 transition-all hover:border-amber-400/60 hover:bg-amber-400/20 hover:shadow-[0_0_20px_-6px] hover:shadow-amber-400/50 active:scale-[0.98]"
            >
              <ArrowUpFromLine className="size-3.5 transition-transform group-hover:-translate-y-0.5" />
              Withdraw
              <ExternalLink className="size-3 text-amber-400/60" />
            </a>
          </div>
          <div className="flex justify-center">
            <BrokerLinkChips row={fundRow} />
          </div>
          <p className="text-center text-[9px] leading-4 text-muted-foreground/60">
            {funding.status === "validating"
              ? "Verifying funding links…"
              : funding.status === "done" && fundingFallback
                ? `${brokerMeta.label} deposit/withdraw links above auto-fix — anything marked Fallback opens the cabinet root instead.`
                : `Funding links open the ${brokerMeta.label} cabinet directly — sign in with the credentials stored when you connected.`}
          </p>
        </div>
      </div>

      {/* Prominent balance-bridge status bar — the active account's sync
          freshness, live stale countdown, whole-bridge health + one-click
          sync / cabinet actions */}
      <BalanceBridgeStatusBar t={t} />

      {/* Cross-broker session P&L — net of every settled trade this session,
          across all brokers the machine has traded */}
      <div
        data-testid="cross-broker-pnl"
        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/50 px-3 py-2"
      >
        <p className="flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
          <TrendingUp className="size-3 text-amber-400" />
          Session P&L · all brokers
        </p>
        <p
          className={`font-mono text-xs font-extrabold tabular-nums ${
            t.pnlToday.net > 0
              ? "text-emerald-300"
              : t.pnlToday.net < 0
                ? "text-rose-300"
                : "text-muted-foreground"
          }`}
        >
          {sessionPnlLine(t.pnlToday)}
        </p>
      </div>

      {/* Auto-sync · Balance Bridge — the automated seamless route for real
          demo/live balances (ledger auto-tracking + web/mobile bridge push) */}
      <div className="mt-3">
        <BalanceBridgePanel t={t} />
      </div>

      {/* Overlay Bridge · Broker Userscript — the Violentmonkey overlay that
          runs on the browser where the broker cabinet is open: mirror the
          terminal's balances/signals/tickets on the broker page and sync the
          real balance back with one click (no page disruption) */}
      <div className="mt-3">
        <OverlayScriptPanel t={t} />
      </div>

      {/* EA Bridge · InstaForex MetaTrader — downloadable MQL4/MQL5 Expert
          Advisors + bridge server for autonomous trade execution.
          Only mounts when broker is instaforex to avoid hooks-rules violation. */}
      {t.broker === "instaforex" && (
        <div className="mt-3">
          <EaBridgePanel t={t} />
        </div>
      )}

      {/* Headway Bridge · Playwright browser automation — physical clicks
          for manual mode, non-physical clicks for auto mode.
          Only mounts when broker is headway to avoid hooks-rules violation. */}
      {t.broker === "headway" && (
        <div className="mt-3">
          <HeadwayBridgePanel t={t} />
        </div>
      )}

      {/* Per-broker balance sync cards — every other connected broker, with
          demo/live ledgers that update live from each broker's cabinet */}
      <BrokerBalanceCards t={t} />
    </div>
  );
}
