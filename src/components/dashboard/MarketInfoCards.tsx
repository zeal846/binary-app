import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import {
  MARKET_SESSIONS,
  nextSessionOpenIn,
  sessionProgress,
  sessionState,
} from "@/lib/market-sessions";
import type { SessionState } from "@/lib/market-sessions";
import {
  filterNews,
  getHaltedByNews,
  getNewsForToday,
} from "@/lib/news-calendar";
import type { ImpactLevel } from "@/lib/news-calendar";
import { formatCountdown } from "@/lib/trading-utils";
import { AlertTriangle, CalendarClock, Globe2, Newspaper } from "lucide-react";
import { useMemo, useState } from "react";

const fmtUtcHour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const utcHm = (ts: number) => new Date(ts).toISOString().slice(11, 16);

// ---------------------------------------------------------------------------
// Market sessions — Sydney / Tokyo / London / New York windows + trade gating
// ---------------------------------------------------------------------------

export function MarketSessionsCard({ t }: { t: TradingTerminal }) {
  const sessions = useMemo(
    () =>
      MARKET_SESSIONS.map((s) => ({
        ...s,
        state: sessionState(s, t.now),
        progress: sessionProgress(s, t.now),
      })),
    [t.now],
  );

  const stateDot = (state: SessionState) => {
    switch (state) {
      case "open":
        return "bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400/60";
      case "opening":
      case "closing":
        return "bg-amber-400 shadow-[0_0_6px] shadow-amber-400/60 animate-pulse";
      default:
        return "bg-zinc-600";
    }
  };
  const stateBar = (state: SessionState) => {
    switch (state) {
      case "open":
        return "bg-emerald-400/70";
      case "opening":
      case "closing":
        return "bg-amber-400/80";
      default:
        return "bg-zinc-600/40";
    }
  };
  const stateTag = (state: SessionState, s: (typeof sessions)[number]) => {
    if (state === "opening") return `opens soon`;
    if (state === "closing") return `closing soon`;
    return null;
  };
  const next = useMemo(() => nextSessionOpenIn(t.now), [t.now]);

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Globe2 className="size-4 text-amber-400" /> Market Sessions
          </CardTitle>
          <button
            type="button"
            onClick={t.toggleSessionsGate}
            title="Gate auto-trades to the selected sessions only"
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider transition-colors ${
              t.sessionsEnabled
                ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <CalendarClock className="size-3" />
            {t.sessionsEnabled ? "Gate on" : "Gate off"}
          </button>
        </div>
        <p className="text-[10px] text-muted-foreground">
          Next open: {next.session.abbrev} in{" "}
          <b className="font-mono text-foreground tabular-nums">
            {formatCountdown(next.ms)}
          </b>{" "}
          · London+New York overlap = high-liquidity window
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {sessions.map((s) => (
          <div
            key={s.id}
            className="rounded-lg border border-border/50 bg-card/60 px-2.5 py-2 transition-colors hover:border-border"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`size-2 rounded-full ${stateDot(s.state)}`}
                />
                <p className="text-xs font-extrabold">
                  {s.name}{" "}
                  <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {s.region}
                  </span>
                </p>
                {stateTag(s.state, s) && (
                  <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[8px] font-extrabold uppercase tracking-wider text-amber-300">
                    {stateTag(s.state, s)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {fmtUtcHour(s.openUTC)}–{fmtUtcHour(s.closeUTC)} UTC · {s.durationH}h/day
                </span>
                <button
                  type="button"
                  onClick={() => t.toggleSessionId(s.id)}
                  title={t.enabledSessions.includes(s.id) ? "Exclude from gate" : "Include in gate"}
                  className={`rounded-md border px-1.5 py-0.5 text-[9px] font-extrabold transition-colors ${
                    t.enabledSessions.includes(s.id)
                      ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                      : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {t.enabledSessions.includes(s.id) ? "ON" : "OFF"}
                </button>
              </div>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border/40">
              <div
                className={`h-full rounded-full transition-all ${stateBar(s.state)}`}
                style={{ width: `${Math.round(s.progress * 100)}%` }}
              />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// News filter — economic calendar with trading-halt windows
// ---------------------------------------------------------------------------

export function NewsFilterCard({ t }: { t: TradingTerminal }) {
  const all = useMemo(() => getNewsForToday(t.now), [t.now]);
  const [maxImpact, setMaxImpact] = useState<ImpactLevel>("high");
  const visible = useMemo(
    () => filterNews(all, { maxImpact, currencies: ["USD", "EUR", "GBP", "JPY"] }),
    [all, maxImpact],
  );
  const halt = useMemo(() => getHaltedByNews(all, t.now), [all, t.now]);

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Newspaper className="size-4 text-amber-400" /> News Filter
          </CardTitle>
          <button
            type="button"
            onClick={t.toggleNewsFilter}
            title="Hold auto-trades around high-impact releases"
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider transition-colors ${
              t.newsFilterEnabled
                ? "border-rose-400/40 bg-rose-400/10 text-rose-300"
                : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <AlertTriangle className="size-3" />
            {t.newsFilterEnabled ? "Hold on" : "Hold off"}
          </button>
        </div>
        <div className="flex items-center gap-1">
          {(["high", "medium", "low"] as const).map((imp) => (
            <button
              key={imp}
              type="button"
              onClick={() => setMaxImpact(imp)}
              className={`rounded-md px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                maxImpact === imp
                  ? "bg-amber-500/15 text-amber-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {imp}+ only
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-1.5">
        {halt && t.newsFilterEnabled && (
          <div className="rounded-lg border border-rose-400/40 bg-rose-400/10 p-2.5 text-[11px] text-rose-300">
            <AlertTriangle className="mr-1 inline size-3.5" />
            HOLD — <b>{halt.title}</b> ({halt.impact.toUpperCase()}, {utcHm(halt.at)} UTC) is
            inside its halt window. Machine stands by.
          </div>
        )}
        {visible.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            No {maxImpact}+ events on the demo calendar for today.
          </p>
        ) : (
          visible.map((e) => {
            const inWindow = t.newsFilterEnabled && Math.abs(t.now - e.at) <= e.windowMin * 60_000;
            return (
              <div
                key={e.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                  inWindow
                    ? "border-rose-400/40 bg-rose-400/10"
                    : "border-border/50 bg-card/60"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                    {utcHm(e.at)}
                  </span>
                  <span className="text-[10px] font-bold">{e.currency}</span>
                  <p className="truncate text-[11px] font-semibold">{e.title}</p>
                </div>
                <span
                  className={`rounded px-1.5 py-0.5 text-[8px] font-extrabold uppercase ${
                    e.impact === "high"
                      ? "bg-rose-400/15 text-rose-300"
                      : e.impact === "medium"
                        ? "bg-amber-400/15 text-amber-300"
                        : "bg-zinc-400/15 text-zinc-300"
                  }`}
                >
                  {e.impact}
                </span>
              </div>
            );
          })
        )}
        <p className="mt-1 text-center text-[9px] text-muted-foreground/60">
          Demo economic calendar — swap in a live news API to replace it.
        </p>
      </CardContent>
    </Card>
  );
}
