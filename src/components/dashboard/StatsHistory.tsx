import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { clockTime, formatUsd } from "@/lib/trading-utils";
import { VoteChip } from "./shared";
import {
  BarChart3,
  Gauge,
  History,
  MousePointerClick,
  TrendingDown,
  TrendingUp,
  Users,
  Zap,
} from "lucide-react";
import { useState } from "react";

/** Filter for the history table — all trades or a single execution mode. */
type ModeFilter = "all" | "auto" | "manual";

/** All-time stats row with an equity sparkline. */
export function StatsRow({ t }: { t: TradingTerminal }) {
  const settled = t.trades.filter(
    (x) => x.status !== "open" && x.status !== "void",
  );
  const wins = settled.filter((x) => x.status === "win").length;
  const winRate = settled.length ? (wins / settled.length) * 100 : 0;
  const net = settled.reduce((s, x) => s + x.result, 0);
  let streak = 0;
  for (const x of settled) {
    if (x.status === "win") {
      if (streak >= 0) streak += 1;
      else break;
    } else {
      if (streak <= 0) streak -= 1;
      else break;
    }
  }

  // Max drawdown (in $) over the settled sequence.
  let run = 0;
  let peak = 0;
  let maxDd = 0;
  for (const x of settled) {
    run += x.result;
    peak = Math.max(peak, run);
    maxDd = Math.min(maxDd, run - peak);
  }

  // Longest losing streak (consecutive losses anywhere in history).
  let longestLossStreak = 0;
  let curLossStreak = 0;
  for (const x of settled) {
    if (x.status === "loss") {
      curLossStreak += 1;
      longestLossStreak = Math.max(longestLossStreak, curLossStreak);
    } else {
      curLossStreak = 0;
    }
  }

  // Per-mode breakdown — auto (non-physical) vs manual (physical click).
  const autoTrades = settled.filter((x) => (x.mode ?? "auto") === "auto");
  const manualTrades = settled.filter((x) => (x.mode ?? "auto") === "manual");
  const winRateOf = (arr: typeof settled) =>
    arr.length
      ? Math.round(
          (arr.filter((x) => x.status === "win").length / arr.length) * 100,
        )
      : null;

  // equity sparkline
  const chrono = [...settled].reverse();
  const pts = chrono.reduce<number[]>(
    (all, x) => [...all, (all[all.length - 1] ?? 0) + x.result],
    [],
  );
  const eqMin = Math.min(0, ...pts);
  const eqMax = Math.max(0, ...pts);
  const spanEq = eqMax - eqMin || 1;
  const sparkW = 200;
  const sparkH = 44;
  const poly = pts
    .map((v, i) => {
      const px = (i / Math.max(1, pts.length - 1)) * (sparkW - 6) + 3;
      const py = 3 + (1 - (v - eqMin) / spanEq) * (sparkH - 6);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");
  const color = net >= 0 ? "var(--up, #10b981)" : "var(--down, #f43f5e)";

  // Dissent holds this session — gate-cleared signals the machine held
  // because too much agent weight opposed the direction.
  const dissentHolds = t.signalLog.filter((e) => e.dissentHeld).length;

  const items = [
    { label: "Total trades", value: String(settled.length), icon: <History className="size-4" /> },
    { label: "Win rate", value: `${winRate.toFixed(0)}%`, icon: <Gauge className="size-4" /> },
    {
      label: "Net P/L",
      value: formatUsd(net, { sign: true }),
      icon: <BarChart3 className="size-4" />,
      tone: net >= 0 ? "text-emerald-400" : "text-rose-400",
    },
    {
      label: "Streak",
      value: streak > 0 ? `${streak}W` : streak < 0 ? `${-streak}L` : "—",
      icon: <TrendingUp className="size-4" />,
    },
    {
      label: "Max drawdown",
      value: formatUsd(maxDd, { sign: true }),
      icon: <TrendingDown className="size-4" />,
      tone: "text-rose-400",
    },
    {
      label: "Longest loss streak",
      value: `${longestLossStreak}L`,
      icon: <TrendingDown className="size-4" />,
      tone: longestLossStreak >= 3 ? "text-rose-400" : undefined,
    },
    {
      label: "Dissent holds",
      value: String(dissentHolds),
      icon: <Users className="size-4" />,
      tone: dissentHolds > 0 ? "text-amber-400" : undefined,
    },
  ];

  const modeRows = [
    {
      key: "auto" as const,
      label: "Auto",
      hint: "non-physical",
      arr: autoTrades,
      icon: <Zap className="size-3.5 text-sky-400" />,
    },
    {
      key: "manual" as const,
      label: "Manual",
      hint: "physical",
      arr: manualTrades,
      icon: <MousePointerClick className="size-3.5 text-emerald-400" />,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-8">
      {items.map((it) => (
        <Card key={it.label} className="border-border/70 shadow-none">
          <CardContent className="flex items-center gap-3 p-3.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
              {it.icon}
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                {it.label}
              </p>
              <p className={`truncate text-sm font-extrabold tabular-nums ${it.tone ?? ""}`}>
                {it.value}
              </p>
            </div>
          </CardContent>
        </Card>
      ))}
      <Card className="border-border/70 shadow-none">
        <CardContent className="p-3.5">
          <p className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <Gauge className="size-3.5 text-amber-400" /> Win rate by mode
          </p>
          <div className="flex flex-col gap-2">
            {modeRows.map((r) => {
              const pct = winRateOf(r.arr);
              return (
                <div
                  key={r.key}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    {r.icon}
                    <span className="font-semibold">{r.label}</span>
                    <span className="hidden sm:inline">· {r.hint}</span>
                  </span>
                  <span className="text-xs font-extrabold tabular-nums">
                    {pct === null ? "—" : `${pct}%`}
                    <span className="ml-1 font-normal text-muted-foreground">
                      {r.arr.length} trades
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
      <Card className="border-border/70 shadow-none">
        <CardContent className="p-3.5">
          <p className="mb-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <TrendingDown className="size-3.5" /> Equity
          </p>
          {pts.length >= 2 ? (
            <svg viewBox={`0 0 ${sparkW} ${sparkH}`} className="h-11 w-full">
              <polyline
                points={poly}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <div className="flex h-11 items-center justify-center text-[10px] text-muted-foreground">
              No settled trades yet
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Latest settled/open trades table. When `modeFilter`/`onModeFilterChange`
 * are provided the filter is controlled (persisted per user by the terminal);
 * otherwise it falls back to local state.
 */
export function HistoryTable({
  t,
  modeFilter,
  onModeFilterChange,
}: {
  t: TradingTerminal;
  modeFilter?: ModeFilter;
  onModeFilterChange?: (m: ModeFilter) => void;
}) {
  const [localModeFilter, setLocalModeFilter] = useState<ModeFilter>("all");
  const activeFilter = modeFilter ?? localModeFilter;
  const applyFilter = (m: ModeFilter) => {
    if (onModeFilterChange) onModeFilterChange(m);
    else setLocalModeFilter(m);
  };
  const visible = t.trades.filter((tr) =>
    activeFilter === "all" ? true : (tr.mode ?? "auto") === activeFilter,
  );
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <History className="size-4 text-amber-400" /> Trade History
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
              {t.pair ?? "Gold OTC"}
            </span>
          </CardTitle>
          {/* Mode filter — All / Auto / Manual */}
          <div
            className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5"
            aria-label="Filter by mode"
          >
            {(["all", "auto", "manual"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={activeFilter === m}
                aria-label={`Filter: ${m === "all" ? "All" : m}`}
                onClick={() => applyFilter(m)}
                className={`rounded-md px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                  activeFilter === m
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {m === "all" ? "All" : m}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {t.trades.length === 0
              ? "No trades yet — the machine is waiting for its first high-confidence setup."
              : "No trades in this mode yet."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-2.5 font-bold">Time</th>
                  <th className="px-4 py-2.5 font-bold">Pair</th>
                  <th className="px-4 py-2.5 font-bold">Direction</th>
                  <th className="px-4 py-2.5 font-bold">Mode</th>
                  <th className="px-4 py-2.5 text-right font-bold">Risk</th>
                  <th className="px-4 py-2.5 text-right font-bold">Expiry</th>
                  <th className="px-4 py-2.5 text-right font-bold">AI</th>
                  <th className="px-4 py-2.5 text-right font-bold">Payout</th>
                  <th className="px-4 py-2.5 text-right font-bold">Result</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, 12).map((tr) => (
                  <tr
                    key={tr._id}
                    className="border-b border-border/40 transition-colors last:border-0 hover:bg-accent/40"
                  >
                    <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground tabular-nums">
                      {clockTime(tr.openedAt)}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-semibold">{tr.pair}</td>
                    <td className="px-4 py-2.5">
                      <VoteChip vote={tr.direction} />
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        title={
                          tr.mode === "manual"
                            ? "Executed via a physical click"
                            : "Executed via a non-physical call"
                        }
                        className={`inline-block rounded-md border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider ${
                          tr.mode === "manual"
                            ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                            : "border-sky-400/30 bg-sky-400/10 text-sky-300"
                        }`}
                      >
                        {tr.mode === "manual" ? "MANUAL" : "AUTO"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">
                      ${tr.amount.toFixed(2)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {tr.expirySeconds}s
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">
                      {tr.confidence}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-muted-foreground">
                      +{tr.payoutPct}%
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono text-xs font-bold tabular-nums ${
                        tr.status === "win"
                          ? "text-emerald-400"
                          : tr.status === "loss"
                            ? "text-rose-400"
                            : tr.status === "void"
                              ? "text-amber-400"
                              : "text-sky-400"
                      }`}
                    >
                      {tr.status === "open" ? (
                        "· OPEN ·"
                      ) : tr.status === "void" ? (
                        <span title="Void — no server-verifiable outcome. The stake was refunded in full and the trade is excluded from win rate and P&L.">
                          · VOID ·
                        </span>
                      ) : (
                        formatUsd(tr.result, { sign: true })
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
