import { api } from "@/convex/_generated/api";
import { BROKERS, TRADE_PAIR, resolveReminderDelay } from "@/convex/lib/constants";
import { Switch } from "@/components/ui/switch";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { buildRouteTicket } from "@/lib/trade-route";
import { clockTime, formatUsd } from "@/lib/trading-utils";
import { useMutation, useQuery } from "convex/react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Radio,
  Route,
  XCircle,
  Zap,
} from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";

/** Human label for a broker-action status chip. */
const ACTION_STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: "pending · awaiting overlay", tone: "text-amber-300" },
  acknowledged: { label: "acknowledged · executing in cabinet", tone: "text-sky-300" },
  done: { label: "executed in cabinet", tone: "text-emerald-300" },
  failed: { label: "failed in cabinet", tone: "text-rose-300" },
};

/** Human label per broker-action type. */
const ACTION_TYPE: Record<string, string> = {
  placeTrade: "Trade",
  selectAsset: "Asset",
  selectTimeframe: "Timeframe",
};

/**
 * Live trade-through — the real-broker leg of every execution.
 *
 * Binary brokers expose no public trading API, so this panel turns each
 * machine execution into an exact order ticket, ROUTES it to the selected
 * broker's cabinet (persisted in the backend — pair, direction, amount,
 * expiry and payout the terminal is about to place), and keeps the recent
 * routed tickets visible with one-click confirmation so the operator can
 * audit what was handed to each broker and mark it confirmed.
 */
export function TradeThroughPanel({ t }: { t: TradingTerminal }) {
  const brokerMeta = BROKERS.find((b) => b.id === t.broker) ?? BROKERS[0];
  const routesQuery = useQuery(api.trading.tradeRoutes.list, {});
  const routes = useMemo(() => routesQuery ?? [], [routesQuery]);
  const routeToBroker = useMutation(api.trading.tradeRoutes.route);
  const confirmRoute = useMutation(api.trading.tradeRoutes.confirm);

  // The exact ticket the machine will place next (or is placing now). The
  // signal board can vote HOLD, so only a clear BUY/SELL is routable.
  const signalDir = t.signal?.direction;
  const direction =
    t.openTrade?.direction ??
    (signalDir === "BUY" || signalDir === "SELL" ? signalDir : null);
  const ticket = useMemo(
    () =>
      buildRouteTicket({
        broker: t.broker,
        brokerLabel: brokerMeta.label,
        pair: t.pair ?? TRADE_PAIR,
        direction,
        amount: t.effectiveRiskAmount ?? t.riskAmount ?? 0,
        payoutPct: t.payoutPct,
        expirySeconds: t.timeframe.seconds,
      }),
    [t.broker, brokerMeta.label, direction, t.effectiveRiskAmount, t.riskAmount, t.payoutPct, t.timeframe.seconds, t.pair],
  );

  // This broker's routes, newest first — the receipt + audit history.
  const brokerRoutes = useMemo(
    () => routes.filter((r) => r.broker === t.broker).slice(0, 5),
    [routes, t.broker],
  );
  const lastRoute = brokerRoutes[0];
  const up = ticket?.direction === "BUY";
  // Overlay Bridge — the newest broker command for this broker drives the
  // execution-status chip (pending → acked → done/failed) in real time.
  const lastAction = (t.brokerActions ?? []).find((a) => a.broker === t.broker) ?? null;
  // Effective unconfirmed-reminder delay for THIS broker — the broker's
  // override wins, else the global default (clamped 5–1440 min).
  const reminderDelay = resolveReminderDelay(
    t.broker,
    t.reminderDelayMinutes,
    t.reminderDelayByBroker,
  );

  const handleRoute = () => {
    if (!ticket) return;
    window.open(brokerMeta.portalUrl, "_blank", "noopener,noreferrer");
    void routeToBroker(ticket)
      .then(() => {
        toast(
          `Trade ticket routed to ${brokerMeta.label} — confirm it in your cabinet.`,
        );
      })
      .catch(() => {});
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      data-testid="trade-through-panel"
      className="rounded-xl border border-amber-400/20 bg-amber-400/[0.04] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
          <Route className="size-3.5 text-amber-400" />
          Trade-through · {brokerMeta.label}
        </p>
        <span
          className="text-[9px] text-muted-foreground/70"
          title="Brokers expose no public API — the ticket opens your signed-in cabinet for one-click confirmation"
        >
          cabinet-confirmed, no API
        </span>
      </div>

      {/* Order ticket — exactly what the machine places next */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border/70 bg-card/70 px-2.5 py-2">
        <span
          className={`flex items-center gap-1 text-xs font-extrabold tabular-nums ${
            ticket === null
              ? "text-muted-foreground"
              : up
                ? "text-emerald-300"
                : "text-rose-300"
          }`}
        >
          {ticket?.direction === "BUY" ? (
            <ArrowUpRight className="size-3.5" />
          ) : ticket?.direction === "SELL" ? (
            <ArrowDownRight className="size-3.5" />
          ) : (
            <Zap className="size-3.5" />
          )}
          {ticket ? `${ticket.direction} ${ticket.pair}` : `BUY/SELL ${t.pair ?? TRADE_PAIR}`}
        </span>
        <span className="text-[10px] font-bold tabular-nums text-muted-foreground">
          {formatUsd(ticket?.amount ?? t.effectiveRiskAmount ?? t.riskAmount ?? 0)}
        </span>
        <span className="text-[10px] font-bold text-muted-foreground">
          {t.timeframe.label}
        </span>
        <span className="text-[10px] font-bold tabular-nums text-amber-300">
          ~{t.payoutPct}%
        </span>
      </div>

      {/* Overlay Bridge execution status — every command the terminal sent to
          this broker's cabinet (trade, asset, timeframe) rendered live as the
          userscript picks it up, executes it and reports back. */}
      <div className="mt-2 rounded-lg border border-border/60 bg-card/60 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <Radio className="size-3 text-sky-400" />
            Overlay execution
          </p>
          {lastAction && (
            <span
              className={`font-mono text-[9px] font-extrabold uppercase tracking-wider ${
                ACTION_STATUS[lastAction.status]?.tone ?? "text-muted-foreground"
              }`}
            >
              {ACTION_STATUS[lastAction.status]?.label ?? lastAction.status}
            </span>
          )}
        </div>
        {lastAction ? (
          <div className="mt-1.5 space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9px]">
              <span className="font-extrabold text-foreground">
                {ACTION_TYPE[lastAction.type] ?? lastAction.type}
                {lastAction.type === "placeTrade" && lastAction.payload.direction
                  ? ` · ${lastAction.payload.direction} ${lastAction.payload.pair ?? ""}`
                  : lastAction.type === "selectTimeframe"
                    ? ` · ${lastAction.payload.timeframe ?? ""}`
                    : ` · ${lastAction.payload.pair ?? ""}`}
              </span>
              <span className="text-muted-foreground">
                {clockTime(lastAction.createdAt)}
              </span>
              {lastAction.mode && (
                <span className="uppercase tracking-wider text-muted-foreground/70">
                  {lastAction.mode}
                </span>
              )}
            </div>
            {lastAction.status === "pending" && (
              <p className="flex items-center gap-1 text-[9px] text-amber-300/90">
                <Loader2 className="size-2.5 animate-spin" />
                Waiting for the overlay on {brokerMeta.label} to pick this up —
                is the userscript running on the cabinet?
              </p>
            )}
            {lastAction.status === "failed" && lastAction.error && (
              <p className="text-[9px] leading-3.5 text-rose-300/90">
                {lastAction.error}
              </p>
            )}
            {lastAction.status === "done" && (
              <p className="text-[9px] leading-3.5 text-emerald-300/80">
                Performed on the real cabinet — the overlay re-reads the
                balance and re-anchors this broker's ledger automatically.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
            No commands sent to this broker yet. The first trade or timeframe
            change routes a real execution command to the cabinet overlay.
          </p>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <AnimatePresence mode="wait">
          {lastRoute ? (
            <motion.p
              key={`routed-${lastRoute.routedAt}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-300"
            >
              <CheckCircle2 className="size-3" />
              Routed {clockTime(lastRoute.routedAt)} ·{" "}
              {lastRoute.confirmedAt != null ? "confirmed" : "confirm in cabinet"}
            </motion.p>
          ) : (
            <motion.p
              key="idle"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-[9px] leading-3.5 text-muted-foreground/70"
            >
              When the machine executes, hand the same ticket to{" "}
              {brokerMeta.label} to keep the ledger honest.
            </motion.p>
          )}
        </AnimatePresence>
        <button
          type="button"
          data-testid="route-to-broker"
          onClick={handleRoute}
          disabled={ticket === null}
          title={
            ticket === null
              ? "Waiting for a signal — route the ticket once the machine has a direction"
              : `Open the ${brokerMeta.label} cabinet with this exact ticket for one-click confirmation`
          }
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-amber-300 transition-colors hover:border-amber-400/60 hover:bg-amber-400/20 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-amber-400/30 disabled:hover:bg-amber-400/10"
        >
          {lastRoute ? (
            <>
              Open cabinet
              <ExternalLink className="size-3" />
            </>
          ) : (
            <>
              Place on {brokerMeta.label}
              <ExternalLink className="size-3" />
            </>
          )}
        </button>
      </div>

      {/* Unconfirmed-reminder delay — per-broker, so each broker reminds at
          its own pace before the cron emails the ticket owner */}
      <div className="mt-2 rounded-lg border border-border/60 bg-card/60 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <Bell className="size-3 text-amber-400" />
            Unconfirmed reminder
          </p>
          <span
            data-testid="reminder-delay-chip"
            className="font-mono text-[10px] font-bold tabular-nums text-amber-300"
          >
            {reminderDelay} min
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {[10, 30, 60, 120].map((m) => (
            <button
              key={m}
              type="button"
              title={`Remind me ${m} minutes after a ticket is routed without cabinet confirmation`}
              onClick={() => t.changeReminderDelay(m)}
              className={`rounded-md border px-2 py-1 font-mono text-[10px] font-bold tabular-nums transition-colors ${
                reminderDelay === m
                  ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {m}m
            </button>
          ))}
        </div>
        <p className="mt-1 text-[9px] leading-3.5 text-muted-foreground/70">
          Remembered per broker — the email nudge arrives only while a routed
          ticket sits unconfirmed; confirming it silences the reminder.
        </p>
      </div>

      {/* Auto-route executions — every placed trade lands on this broker's
          ticket ledger automatically; the operator only confirms in the
          cabinet (persisted per user in settings). */}
      <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-2.5 py-2">
        <div className="min-w-0">
          <p className="text-[9px] font-extrabold uppercase tracking-wider">
            Auto-route executions
          </p>
          <p className="mt-0.5 text-[9px] leading-3.5 text-muted-foreground/70">
            Each trade the machine places is routed to the {brokerMeta.label}{" "}
            ticket ledger automatically — your only step is confirming in the
            cabinet.
          </p>
        </div>
        <Switch
          data-testid="auto-route-switch"
          checked={t.autoRoute ?? false}
          onCheckedChange={t.toggleAutoRoute}
          className="shrink-0"
        />
      </div>

      {/* Persisted route history — audit what was handed to this broker */}
      {brokerRoutes.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
          {brokerRoutes.map((r) => (
            <li
              key={r._id}
              className="flex items-center justify-between gap-2 text-[9px]"
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <span
                  className={`font-extrabold tabular-nums ${
                    r.direction === "BUY" ? "text-emerald-300" : "text-rose-300"
                  }`}
                >
                  {r.direction}
                </span>
                <span className="truncate text-muted-foreground">
                  {r.pair} · {formatUsd(r.amount)} · {clockTime(r.routedAt)}
                </span>
              </span>
              {r.confirmedAt != null ? (
                <span className="flex shrink-0 items-center gap-1 font-extrabold uppercase tracking-wider text-emerald-300">
                  <Check className="size-2.5" /> confirmed
                </span>
              ) : (
                <button
                  type="button"
                  title={`Mark this ${r.direction} ${r.pair} ticket as confirmed on ${brokerMeta.label}`}
                  onClick={() => {
                    void confirmRoute({ routeId: r._id }).catch(() => {});
                  }}
                  className="shrink-0 rounded border border-border px-1.5 py-0.5 font-extrabold uppercase tracking-wider text-muted-foreground transition-colors hover:border-emerald-400/40 hover:bg-emerald-400/10 hover:text-emerald-300"
                >
                  mark confirmed
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </motion.div>
  );
}
