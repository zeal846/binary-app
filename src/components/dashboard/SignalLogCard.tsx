import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { clockTime } from "@/lib/trading-utils";
import { VoteChip } from "./shared";
import { useQuery } from "convex/react";
import { ChevronDown, ChevronUp, Download, ScrollText } from "lucide-react";
import { useState } from "react";

/** Live signal log — every analysis cycle the ensemble ran, with a Guard tab
 *  for payout- AND dissent-guard holds and CSV export for both views. */
export function SignalLogCard({ t }: { t: TradingTerminal }) {
  const [open, setOpen] = useState(true);
  const [view, setView] = useState<"analysis" | "guards">("analysis");
  const cycles = useQuery(api.cycles.list) ?? [];
  const guardEvents = useQuery(api.guardEvents.list) ?? [];

  const exportGuardCsv = () => {
    const rows = guardEvents.map((g) => [
      new Date(g.at).toISOString(),
      g.direction,
      g.consensus,
      g.payout,
      g.minPayout,
      g.reason ?? "payout",
      g.dissent ?? 0,
    ]);
    const csv = [
      [
        "time_utc",
        "direction",
        "consensus",
        "payout_pct",
        "min_payout_pct",
        "reason",
        "dissent_pct",
      ],
      ...rows,
    ]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `binary-ai-guard-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const rows = cycles.map((c) => [
      new Date(c.at).toISOString(),
      c.source,
      c.direction,
      c.consensus,
      c.threshold,
      c.passed ? (c.dissentHeld ? "DISSENT HOLD" : "PASS") : "HOLD",
      c.dissent ?? "",
      c.dissentHeld ? "yes" : "no",
      c.volatility ?? "",
      c.gateway ?? "",
      c.agents.map((a) => `${a.name}:${a.vote}:${Math.round(a.confidence)}`).join(" | "),
    ]);
    const csv = [
      [
        "time_utc",
        "source",
        "direction",
        "consensus",
        "gate",
        "verdict",
        "dissent_pct",
        "dissent_held",
        "volatility",
        "gateway",
        "agents",
      ],
      ...rows,
    ]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `binary-ai-signal-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ScrollText className="size-4 text-amber-400" /> Signal Log
            <Badge variant="secondary" className="text-[9px] font-bold">
              {view === "guards" ? t.guardLog.length : t.signalLog.length}
            </Badge>
          </CardTitle>
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-0.5 rounded-md border border-border bg-card p-0.5">
              {(["analysis", "guards"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  className={`rounded px-1.5 py-0.5 text-[8px] font-extrabold uppercase tracking-wider transition-colors ${
                    view === v
                      ? "bg-amber-500/15 text-amber-300"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {v === "analysis" ? "Analysis" : `Guard · ${t.guardLog.length}`}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={view === "guards" ? exportGuardCsv : exportCsv}
              title={
                view === "guards"
                  ? "Export persisted guard holds (payout + dissent) as CSV"
                  : "Export persisted signal history as CSV"
              }
              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Download className="size-3" /> CSV ·{" "}
              {view === "guards" ? guardEvents.length : cycles.length}
            </button>
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>
          </div>
        </div>
      </CardHeader>
      {open && (
        <CardContent className="max-h-72 overflow-y-auto p-2 md:max-h-[32rem]">
          {view === "guards" ? (
            t.guardLog.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                No guard holds yet — blocked setups will be listed here the
                moment the machine passes consensus but is held by the payout
                guard or the dissent guard.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {t.guardLog.map((g) => (
                  <div
                    key={`${g.at}-${g.direction}-${g.consensus}-${g.reason}`}
                    className={`rounded-lg border px-2.5 py-2 ${
                      g.reason === "dissent"
                        ? "border-rose-400/25 bg-rose-400/[0.05]"
                        : g.reason === "spike"
                          ? "border-sky-400/30 bg-sky-400/[0.05]"
                          : "border-amber-400/20 bg-amber-400/[0.04]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                        {clockTime(g.at)}
                      </span>
                      <VoteChip vote={g.direction} />
                      <span className="font-mono text-[10px] font-bold tabular-nums text-amber-300">
                        {g.consensus}% consensus
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between">
                      {g.reason === "dissent" ? (
                        <>
                          <span className="text-[9px] font-bold uppercase tracking-wider text-rose-400/90">
                            Held by dissent guard
                          </span>
                          <span className="font-mono text-[9px] font-bold tabular-nums text-rose-400/90">
                            {g.dissent ?? 0}% of the board opposes
                          </span>
                        </>
                      ) : g.reason === "spike" ? (
                        <>
                          <span className="text-[9px] font-bold uppercase tracking-wider text-sky-400/90">
                            Volatility spike hold
                          </span>
                          <span className="font-mono text-[9px] font-bold tabular-nums text-sky-400/90">
                            vol {g.volatility?.toFixed(2) ?? "—"}× above guard
                          </span>
                        </>
                      ) : g.reason === "band" ? (
                        <>
                          <span className="text-[9px] font-bold uppercase tracking-wider text-amber-400/80">
                            Held by band guard
                          </span>
                          <span className="font-mono text-[9px] font-bold tabular-nums text-amber-400/90">
                            normal candle under 3× the spread
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="text-[9px] font-bold uppercase tracking-wider text-amber-400/80">
                            Blocked by payout guard
                          </span>
                          <span className="font-mono text-[9px] font-bold tabular-nums text-rose-400/90">
                            payout ~{g.payout}% &lt; {g.minPayout}% min
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : t.signalLog.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              The ensemble hasn&apos;t analysed a window yet — it will appear
              here on the next cycle.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {t.signalLog.map((e) => (
                <div
                  key={`${e.at}-${e.source}-${e.consensus}`}
                  className="rounded-lg border border-border/40 bg-card/50 px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {clockTime(e.at)}
                    </span>
                    <Badge
                      className={`border px-1.5 py-0 text-[8px] font-bold ${
                        e.source === "live"
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-border bg-card text-muted-foreground"
                      }`}
                    >
                      {e.source === "live" ? "LIVE" : "LOCAL"}
                    </Badge>
                    <span
                      className={`font-mono text-[10px] font-bold tabular-nums ${
                        e.passed ? "text-emerald-400" : "text-amber-300"
                      }`}
                    >
                      {e.consensus}% · gate {e.threshold}%
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <VoteChip vote={e.direction} />
                    {e.qualityHeld ? (
                      <Badge
                        title={e.qualityReason}
                        className="border-amber-400/30 bg-amber-400/10 text-[8px] font-bold text-amber-300"
                      >
                        {(e.qualityReason ?? "Quality hold")
                          .split(" — ")[0]
                          .toUpperCase()}
                      </Badge>
                    ) : e.dissentHeld ? (
                      <Badge className="border-rose-400/30 bg-rose-400/10 text-[8px] font-bold text-rose-300">
                        DISSENT HOLD · {e.dissent}% opposes
                      </Badge>
                    ) : (
                      <span
                        className={`text-[9px] font-bold uppercase tracking-wider ${
                          e.passed ? "text-emerald-400" : "text-amber-400/70"
                        }`}
                      >
                        {e.passed ? "Gate cleared → trade" : "Standby — no entry"}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {e.agents.map((a) => (
                      <span
                        key={a.name}
                        title={`${a.name} · ${a.vote} · ${Math.round(a.confidence)}%`}
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                          a.vote === "BUY"
                            ? "bg-emerald-400/10 text-emerald-400"
                            : a.vote === "SELL"
                              ? "bg-rose-400/10 text-rose-400"
                              : "bg-amber-400/10 text-amber-300"
                        }`}
                      >
                        {a.name.slice(0, 4)} {Math.round(a.confidence)}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
