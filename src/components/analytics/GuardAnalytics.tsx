import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TIMEFRAMES } from "@/convex/lib/constants";
import { formatUsd } from "@/lib/trading-utils";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, CircleDollarSign, Gauge, ShieldCheck } from "lucide-react";

interface GuardAnalyticsProps {
  guardDir: "all" | "BUY" | "SELL";
  guardTf: string;
  onFilterChange: (key: "gdir" | "gtf", value: string) => void;
  /** Number of held setups after the current filter (drives empty states). */
  holdsCount: number;
  guardStats: {
    total: number;
    buys: number;
    sells: number;
    avgConsensus: number;
    avgGap: number;
  };
  guardByDay: { name: string; holds: number }[];
  guardByTimeframe: { name: string; holds: number }[];
  guardSavings: {
    riskAvoided: number;
    expectedSaved: number;
    payoutHolds: number;
    dissentHolds: number;
    dissentRiskAvoided: number;
    dissentExpectedSaved: number;
    spikeHolds: number;
    spikeRiskAvoided: number;
    spikeExpectedSaved: number;
  };
  riskAmount: number;
  winRate: number;
}

const tooltipStyle = {
  background: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  fontSize: 12,
};

/** Payout-guard analytics: filter row + holds card + holds-by-timeframe. */
export function GuardAnalytics({
  guardDir,
  guardTf,
  onFilterChange,
  holdsCount,
  guardStats,
  guardByDay,
  guardByTimeframe,
  guardSavings,
  riskAmount,
  winRate,
}: GuardAnalyticsProps) {
  return (
    <>
      {/* Guard analytics filters */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
          <ShieldCheck className="size-3.5 text-amber-400" /> Guard scope
        </span>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          {(["all", "BUY", "SELL"] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onFilterChange("gdir", d)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-bold uppercase transition-colors ${
                guardDir === d
                  ? d === "BUY"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : d === "SELL"
                      ? "bg-rose-500/15 text-rose-300"
                      : "bg-amber-500/15 text-amber-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {d === "all" ? "ALL" : d}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-card p-1">
          <button
            type="button"
            onClick={() => onFilterChange("gtf", "all")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
              guardTf === "all"
                ? "bg-amber-500/15 text-amber-300"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            ALL
          </button>
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.id}
              type="button"
              onClick={() => onFilterChange("gtf", tf.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-bold transition-colors ${
                guardTf === tf.id
                  ? "bg-amber-500/15 text-amber-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </div>

      {/* Guard analytics — persisted payout-guard holds */}
      <div className="mb-4 grid gap-4 xl:grid-cols-3">
        <Card className="border-border/70 shadow-none xl:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ShieldCheck className="size-4 text-amber-400" /> Payout guard holds · 7 days
            </CardTitle>
          </CardHeader>
          <CardContent>
            {/* Guard savings estimate — split by hold reason */}
            <div className="mb-3 grid gap-2 sm:grid-cols-3">
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5">
                <p className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-emerald-400">
                  <CircleDollarSign className="size-3" /> Payout guard ·{" "}
                  {guardSavings.payoutHolds} holds
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums">
                  ≈ {formatUsd(guardSavings.expectedSaved - guardSavings.dissentExpectedSaved - guardSavings.spikeExpectedSaved)}{" "}
                  loss avoided
                </p>
              </div>
              <div className="rounded-xl border border-rose-400/30 bg-rose-400/10 px-3 py-2.5">
                <p className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-rose-400">
                  <ShieldCheck className="size-3" /> Dissent guard ·{" "}
                  {guardSavings.dissentHolds} holds
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums">
                  ≈ {formatUsd(guardSavings.dissentExpectedSaved)} loss avoided
                </p>
              </div>
              <div className="rounded-xl border border-sky-400/30 bg-sky-400/10 px-3 py-2.5">
                <p className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-sky-400">
                  <Activity className="size-3" /> Spike guard ·{" "}
                  {guardSavings.spikeHolds} holds
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums">
                  ≈ {formatUsd(guardSavings.spikeExpectedSaved)} loss avoided
                </p>
              </div>
            </div>
            <p className="mb-4 text-[10px] leading-4 text-muted-foreground">
              {holdsCount} held setups × {formatUsd(riskAmount)} risk ={" "}
              {formatUsd(guardSavings.riskAvoided)} never put at risk — at your{" "}
              {winRate.toFixed(0)}% win rate, ≈
              {formatUsd(guardSavings.expectedSaved)} total expected loss avoided.
            </p>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
                <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  Total holds
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums">
                  {guardStats.total}
                </p>
              </div>
              <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
                <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  BUY / SELL
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums">
                  <span className="text-emerald-400">{guardStats.buys}</span>
                  <span className="text-muted-foreground"> / </span>
                  <span className="text-rose-400">{guardStats.sells}</span>
                </p>
              </div>
              <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
                <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  Avg consensus
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums text-amber-300">
                  {guardStats.avgConsensus.toFixed(0)}%
                </p>
              </div>
              <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
                <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  Avg gap to min
                </p>
                <p className="mt-0.5 text-lg font-extrabold tabular-nums text-rose-300">
                  {guardStats.avgGap.toFixed(1)} pts
                </p>
              </div>
            </div>
            {holdsCount ? (
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={guardByDay} margin={{ top: 6, right: 8, bottom: 0, left: -24 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                    <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                    <YAxis
                      allowDecimals={false}
                      stroke="currentColor"
                      strokeOpacity={0.3}
                      fontSize={10}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(v) => [`${v} holds`, "Guard holds"]}
                    />
                    <Bar
                      dataKey="holds"
                      radius={[6, 6, 0, 0]}
                      fill="var(--gold, #f5c451)"
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="flex h-44 items-center justify-center text-sm text-muted-foreground">
                No payout-guard holds recorded yet.
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="border-border/70 shadow-none">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Gauge className="size-4 text-amber-400" /> Holds by timeframe
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {guardByTimeframe.length ? (
              guardByTimeframe.map((r) => (
                <div key={r.name} className="flex items-center gap-3">
                  <span className="w-9 text-[11px] font-bold">{r.name}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border/40">
                    <div
                      className="h-full rounded-full bg-amber-500"
                      style={{
                        width: `${(r.holds / Math.max(1, guardStats.total)) * 100}%`,
                      }}
                    />
                  </div>
                  <span className="w-12 text-right font-mono text-[11px] font-bold tabular-nums text-amber-300">
                    {r.holds}
                  </span>
                </div>
              ))
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No data yet.
              </p>
            )}
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground/70">
              Holds are bucketed by the payout they were blocked at — 80% = 10S,
              90% = 10M. Every hold here cleared the consensus gate but failed
              the payout guard.
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
