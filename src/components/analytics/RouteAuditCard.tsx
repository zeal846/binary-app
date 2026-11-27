import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { BrokerRouteCounts, RouteLike } from "@/lib/trade-route";
import {
  reminderStatusLabel,
  routeAuditCsv,
  routeAuditStats,
  routeKey,
  routeReminderStatus,
} from "@/lib/trade-route";
import { clockTime, formatUsd } from "@/lib/trading-utils";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  BellOff,
  Clock,
  Download,
  Route,
  ShieldCheck,
} from "lucide-react";

/** One reminder event for a route — from the backend reminderLog query. */
export interface RouteReminderEvent {
  at: number;
  delivered: boolean;
}

/**
 * Route audit — the trade-through paper trail. Per-broker routed vs confirmed
 * counts with confirmation rates (from the backend stats query) plus the
 * newest still-unconfirmed tickets with their live reminder timeline (already
 * reminded / due now / minutes left) and a one-click CSV export. Pure
 * presentational: all math comes from the routeAuditStats / routeAuditCsv /
 * routeReminderStatus pure helpers.
 */
export function RouteAuditCard({
  stats,
  recent,
  reminders,
  delayMinutes,
  delayByBroker,
  now,
}: {
  stats: BrokerRouteCounts[];
  recent: RouteLike[];
  reminders?: Record<string, RouteReminderEvent>;
  delayMinutes?: number;
  delayByBroker?: Record<string, number>;
  now?: number;
}) {
  const audit = routeAuditStats(stats);
  // The reminder timeline needs a current timestamp — when the caller doesn't
  // pass one, tick from a lazy state so no impure Date.now() runs in render.
  const [fallbackNow, setFallbackNow] = useState(() => Date.now());
  useEffect(() => {
    if (now != null) return;
    const id = window.setInterval(() => setFallbackNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [now]);
  const tick = now ?? fallbackNow;
  const unconfirmed = recent
    .filter((r) => r.confirmedAt == null)
    .slice(0, 5);

  const exportCsv = () => {
    const csv = routeAuditCsv(stats, recent, {
      now: tick,
      delayMinutes,
      delayByBroker,
      reminders,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `binary-ai-route-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="border-border/70 shadow-none" data-testid="route-audit-card">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Route className="size-4 text-amber-400" /> Route audit · trade-through
        </CardTitle>
        <button
          type="button"
          data-testid="route-audit-export"
          title="Export the route audit (per-broker counts + ticket timeline) as CSV"
          onClick={exportCsv}
          className="mt-1 flex items-center gap-1.5 rounded-md border border-border/70 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground transition-colors hover:border-amber-400/40 hover:bg-amber-400/10 hover:text-amber-300"
        >
          <Download className="size-3" /> Export CSV
        </button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* Overall confirmation rate */}
        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
          <div className="flex items-center justify-between text-xs">
            <p className="font-bold text-muted-foreground">
              {audit.total} routed · {audit.confirmed} confirmed
            </p>
            <p
              className={`font-mono font-bold tabular-nums ${
                audit.overallRate >= 80
                  ? "text-emerald-400"
                  : audit.overallRate >= 50
                    ? "text-amber-300"
                    : "text-rose-400"
              }`}
            >
              {audit.overallRate.toFixed(0)}% confirmed
            </p>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border/40">
            <div
              className={`h-full rounded-full transition-all ${
                audit.overallRate >= 80
                  ? "bg-emerald-500"
                  : audit.overallRate >= 50
                    ? "bg-amber-500"
                    : "bg-rose-500"
              }`}
              style={{ width: `${Math.min(100, audit.overallRate)}%` }}
            />
          </div>
        </div>

        {/* Per-broker confirmation rates */}
        {audit.byBroker.length ? (
          <div className="flex flex-col gap-2">
            {audit.byBroker.map((b) => (
              <div
                key={b.broker}
                className="rounded-lg border border-border/60 bg-card/60 p-2.5"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <p className="truncate font-bold">{b.brokerLabel}</p>
                  <p className="shrink-0 font-mono font-bold tabular-nums text-muted-foreground">
                    {b.confirmed}/{b.routed}
                  </p>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-border/40">
                    <div
                      className={`h-full rounded-full transition-all ${
                        b.rate >= 80
                          ? "bg-emerald-500"
                          : b.rate >= 50
                            ? "bg-amber-500"
                            : "bg-rose-500"
                      }`}
                      style={{ width: `${Math.min(100, b.rate)}%` }}
                    />
                  </div>
                  <span
                    className={`w-9 text-right font-mono text-[10px] font-bold tabular-nums ${
                      b.rate >= 80
                        ? "text-emerald-400"
                        : b.rate >= 50
                          ? "text-amber-300"
                          : "text-rose-400"
                    }`}
                  >
                    {b.rate.toFixed(0)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[10px] text-muted-foreground/70">
            No routed tickets yet — route an execution from the terminal to
            start the audit trail.
          </p>
        )}

        {/* Newest still-unconfirmed tickets + reminder timeline */}
        {unconfirmed.length > 0 && (
          <div className="rounded-lg border border-amber-400/20 bg-amber-400/[0.04] p-2.5">
            <p className="flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
              <AlertTriangle className="size-3" />
              {unconfirmed.length} awaiting cabinet confirmation
            </p>
            <ul className="mt-1.5 space-y-1.5">
              {unconfirmed.map((r, i) => {
                const status = routeReminderStatus(
                  r,
                  reminders?.[routeKey(r)],
                  tick,
                  (delayByBroker?.[r.broker] ?? delayMinutes ?? 30) * 60_000,
                );
                return (
                  <li
                    key={`${r.broker}-${r.routedAt}-${i}`}
                    className="flex flex-col gap-1 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <ShieldCheck className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate">
                          <span className="font-bold">{r.brokerLabel}</span>{" "}
                          <span
                            className={
                              r.direction === "BUY"
                                ? "font-bold text-emerald-300"
                                : "font-bold text-rose-300"
                            }
                          >
                            {r.direction}
                          </span>{" "}
                          {r.pair}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-muted-foreground">
                        {formatUsd(r.amount)} · {clockTime(r.routedAt)}
                      </span>
                    </div>
                    {status && (
                      <span
                        data-testid="route-reminder-line"
                        className={`flex items-center gap-1 font-mono text-[9px] ${
                          status.kind === "reminded"
                            ? status.delivered === false
                              ? "text-rose-400"
                              : "text-emerald-300"
                            : status.kind === "due"
                              ? "font-bold text-amber-300"
                              : "text-muted-foreground"
                        }`}
                      >
                        {status.kind === "reminded" ? (
                          status.delivered === false ? (
                            <BellOff className="size-2.5" />
                          ) : (
                            <Bell className="size-2.5" />
                          )
                        ) : (
                          <Clock className="size-2.5" />
                        )}
                        {reminderStatusLabel(status)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
