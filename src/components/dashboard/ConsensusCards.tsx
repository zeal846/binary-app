import { Progress } from "@/components/ui/progress";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { AGENT_PROFILES, NLP_BAND_LABEL, nlpBandOf, type Vote } from "@/lib/signal-engine";
import { ConsensusGauge, VoteChip } from "./shared";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  BrainCircuit,
  Cpu,
  Minus,
} from "lucide-react";

/** 17-agent consensus gauge with the live brain toggle and gateway picker. */
export function ConsensusCard({ t }: { t: TradingTerminal }) {
  const sig = t.signal;
  const consensus = sig?.consensus ?? 0;
  const direction = sig?.direction ?? "HOLD";
  const dissent = sig?.dissent ?? 0;
  const reached = consensus >= t.threshold;
  // The machine gates on the volatility-ADAPTIVE dissent cap, so the card's
  // split-board verdict must use the same effective cap (not just the base).
  const vol = t.volatilityRatio ?? 1;
  const effectiveCap = t.effectiveMaxDissent ?? t.maxDissent;
  const dissenting = direction !== "HOLD" && dissent > effectiveCap;
  const regime =
    vol > 1.15
      ? { label: "Volatile", cap: effectiveCap, tone: "rose" }
      : vol < 0.85
        ? { label: "Calm", cap: effectiveCap, tone: "emerald" }
        : { label: "Normal volatility", cap: effectiveCap, tone: "amber" };

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <BrainCircuit className="size-4 text-amber-400" />
            17-Agent Neural Consensus
          </CardTitle>
          <button
            type="button"
            onClick={t.toggleLiveBrain}
            title="Toggle live neural models (Vly AI gateway) vs local heuristics"
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider transition-colors ${
              t.liveEnabled
                ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300 hover:bg-emerald-400/20"
                : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            <Cpu className={`size-3 ${t.liveEnabled ? "animate-pulse" : ""}`} />
            {t.liveEnabled ? "Live brain" : "Local brain"}
          </button>
        </div>
        {t.liveEnabled && (
          <div className="mt-2 flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
            {(["auto", "vly", "openrouter"] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => t.setGateway(g)}
                title={
                  g === "openrouter"
                    ? "OpenRouter unified API (OPENROUTER_API_KEY)"
                    : g === "vly"
                      ? "Built-in Vly AI gateway (VLY_INTEGRATION_KEY)"
                      : "First configured gateway wins"
                }
                className={`flex-1 rounded-md px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                  t.gateway === g
                    ? "bg-amber-500/15 text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {/* Scan mode — the neural network's arbitration philosophy. Dissemble
            (individual-agent scan) is ALWAYS the default for both manual and
            auto; ensemble only when the operator explicitly switches. */}
        <div className="mb-2 flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
          {(["dissemble", "ensemble"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => t.changeScanMode(m)}
              title={
                m === "dissemble"
                  ? "The dissemble scans (default) — individual AI agents alternate; the most decisive agent clears the gate"
                  : "The ensemble scans — all agents vote together; the neural network arbitrates the board"
              }
              className={`flex-1 rounded-md px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider transition-colors ${
                t.scanMode === m
                  ? m === "dissemble"
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-emerald-500/15 text-emerald-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {m} {m === "dissemble" ? "· default" : ""}
            </button>
          ))}
        </div>
        {/* Volatility regime — when the adaptive dissent cap is engaged, the
            card surfaces which regime the machine is gating under. */}
        <div className="mb-2 flex justify-center">
          <span
            data-testid="volatility-regime"
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${
              regime.tone === "rose"
                ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                : regime.tone === "emerald"
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                  : "border-amber-400/30 bg-amber-400/10 text-amber-300"
            }`}
          >
            <Activity className="size-2.5" />
            {regime.label} · cap {regime.cap}%
          </span>
        </div>
        {/* NLP band — the language the neural network speaks about this
            verdict: credible (70-89), high (90-94), very high (95-99). */}
        {direction !== "HOLD" && (
          <div className="mb-2 flex justify-center">
            <span
              data-testid="nlp-band"
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${
                nlpBandOf(consensus) === "highest"
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                  : nlpBandOf(consensus) === "medium"
                    ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                    : "border-sky-400/30 bg-sky-400/10 text-sky-300"
              }`}
            >
              NLP {NLP_BAND_LABEL[nlpBandOf(consensus)]} · {consensus}%
            </span>
          </div>
        )}
        <ConsensusGauge value={consensus} threshold={t.threshold} />
        <div className="mt-2 flex items-center justify-center gap-2">
          {direction === "BUY" && (
            <span className="flex items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-sm font-extrabold text-emerald-300">
              <ArrowUpRight className="size-4" /> BUY {t.pair ?? "Gold OTC"}
            </span>
          )}
          {direction === "SELL" && (
            <span className="flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-400/10 px-3 py-1.5 text-sm font-extrabold text-rose-300">
              <ArrowDownRight className="size-4" /> SELL {t.pair ?? "Gold OTC"}
            </span>
          )}
          {direction === "HOLD" && (
            <span className="flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-sm font-extrabold text-amber-300">
              <Minus className="size-4" /> HOLD — NO ENTRY
            </span>
          )}
        </div>
        <p
          className={`mt-3 text-center text-xs ${
            dissenting
              ? "text-rose-400"
              : reached
                ? "text-emerald-400"
                : "text-muted-foreground"
          }`}
        >
          {dissenting
            ? `${dissent}% dissent — above the ${effectiveCap}% cap, the machine holds this split board.`
            : reached
              ? "Consensus gate cleared — the machine is cleared to trade."
              : `Below the ${t.threshold}% gate — the machine stays on standby.`}
        </p>
        {direction !== "HOLD" && (
          <p className="mt-1 text-center text-[10px] text-muted-foreground">
            {dissent}% of agent weight opposes {direction} ·{" "}
            {dissenting ? "held" : "within dissent cap"}
          </p>
        )}
        {t.liveEnabled && (
          <p className="mt-2 text-center text-[10px] text-muted-foreground">
            {t.liveMeta?.ok
              ? `Live brain: ${t.liveMeta.live?.length ?? 0} models voting` +
                (t.liveMeta.failed?.length
                  ? ` · ${t.liveMeta.failed.length} on local fallback`
                  : "") +
                (t.liveMeta.elapsedMs != null
                  ? ` · ${t.liveMeta.elapsedMs}ms`
                  : "")
              : `Live brain: ${t.liveMeta?.error ?? "warming up…"}`}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Per-agent vote bars for the 17-model AI board + neural network intelligence.
 * The card's NAME follows the scan mode: "Agent Dissemble" (the default
 * individual-agent scan) or "Agent Ensemble" (only when Ensemble is toggled).
 */
export function AgentsCard({ t }: { t: TradingTerminal }) {
  const byName = new Map((t.signal?.agents ?? []).map((a) => [a.name, a]));
  const signalDir = t.signal?.direction ?? "HOLD";
  // An agent dissents when it actively votes against the signal direction.
  const isDissent = (v: Vote) =>
    signalDir !== "HOLD" && v !== "HOLD" && v !== signalDir;

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Bot className="size-4 text-amber-400" />
          {t.scanMode === "ensemble" ? "Agent Ensemble" : "Agent Dissemble"}
          <span className="ml-auto text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
            {signalDir !== "HOLD" && t.signal?.dissent
              ? `${t.signal.dissent}% dissent`
              : "live votes"}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {AGENT_PROFILES.map((p) => {
          const vote = byName.get(p.name);
          const v = vote?.vote ?? "HOLD";
          const conf = vote?.confidence ?? 0;
          const dissent = isDissent(v);
          const barColor =
            v === "BUY"
              ? "bg-emerald-500"
              : v === "SELL"
                ? "bg-rose-500"
                : "bg-amber-500/70";
          return (
            <div
              key={p.name}
              className={`rounded-lg border px-2.5 py-2 transition-colors ${
                dissent
                  ? "border-rose-400/30 bg-rose-400/[0.05] hover:border-rose-400/50"
                  : "border-border/50 bg-card/60 hover:border-border"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-extrabold tracking-wide">
                    {p.name}
                  </p>
                  <p className="truncate text-[9px] uppercase tracking-wider text-muted-foreground">
                    {p.methodology}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {dissent && (
                    <span className="rounded border border-rose-400/40 bg-rose-400/10 px-1 py-px text-[8px] font-extrabold uppercase tracking-wider text-rose-300">
                      dissent
                    </span>
                  )}
                  <VoteChip vote={v} />
                </div>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <Progress value={conf} className="h-1 flex-1" indicatorClassName={barColor} />
                <span className="w-8 text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                  {Math.round(conf)}%
                </span>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
