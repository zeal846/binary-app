import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatCountdown } from "@/lib/trading-utils";
import { AnimatePresence, motion } from "framer-motion";
import {
  BrainCircuit,
  CheckCircle2,
  MousePointerClick,
  Target,
  Zap,
} from "lucide-react";

/**
 * Execution pipeline stepper — the visual execution plan inside the machine
 * controls. Shows the five stages a trade travels through (consensus scan →
 * guide gate → mechanism → execute → settle) and lights up the live stage so
 * it is always obvious where the machine is: scanning, holding on standby,
 * cleared to execute, or settling an open trade.
 */
export function ExecutionPipeline({ t }: { t: TradingTerminal }) {
  const consensus = t.signal?.consensus ?? null;
  const gateMet = !t.confidenceGuideEnabled || (consensus !== null && consensus >= t.threshold);
  const executing = t.placing || !!t.openTrade;
  const settled = !!t.lastResult && !t.openTrade;

  const stages = [
    {
      id: "scan",
      label: "Scan",
      icon: BrainCircuit,
      state:
        consensus !== null || executing || settled
          ? "done"
          : t.running
            ? "active"
            : "idle",
      caption: consensus !== null ? `${consensus}% consensus` : "10 agents",
    },
    {
      id: "guide",
      label: "Guide",
      icon: Target,
      state:
        gateMet || executing || settled
          ? "done"
          : t.running && consensus !== null
            ? "active"
            : "idle",
      caption: `≥${t.threshold}%`,
    },
    {
      id: "mechanism",
      label: "Mechanism",
      icon: MousePointerClick,
      state:
        executing || settled
          ? "done"
          : t.running && gateMet
            ? "active"
            : "idle",
      caption:
        t.mode === "manual" ? "physical clicks" : "non-physical clicks",
    },
    {
      id: "execute",
      label: "Execute",
      icon: Zap,
      state:
        !!t.openTrade || settled
          ? "done"
          : t.placing
            ? "active"
            : t.running && gateMet
              ? "active"
              : "idle",
      caption: t.openTrade?.direction ?? t.signal?.direction ?? "BUY/SELL",
    },
    {
      id: "settle",
      label: "Settle",
      icon: CheckCircle2,
      state:
        settled
          ? "done"
          : t.openTrade
            ? "active"
            : "idle",
      caption: t.lastResult
        ? t.lastResult.won
          ? "WIN"
          : "LOSS"
        : t.openTrade
          ? formatCountdown(t.openTrade.settleAt - t.now)
          : "outcome",
    },
  ];

  // Live status line beneath the stepper.
  let status: string;
  if (!t.running) {
    status = "Machine on standby — no executions will be placed.";
  } else if (t.openTrade) {
    status = `${t.openTrade.direction} ${t.openTrade.pair} open — settling in ${formatCountdown(t.openTrade.settleAt - t.now)}.`;
  } else if (t.placing) {
    status = `Executing ${t.signal?.direction ?? "signal"} via ${
      t.mode === "manual" ? "a physical click" : "a non-physical call"
    } — one trade at a time.`;
  } else if (consensus === null) {
    status = "Scanning the market — waiting for a 10-agent consensus read…";
  } else if (!gateMet) {
    status = `Consensus ${consensus}% is below the ≥${t.threshold}% guide — holding on standby.`;
  } else {
    status = `Consensus ${consensus}% clears the ≥${t.threshold}% guide — the machine ${
      t.mode === "manual"
        ? "physically clicks BUY/SELL one at a time"
        : "executes non-physically, one trade at a time"
    }.`;
  }

  return (
    <div className="mt-3 border-t border-border/60 pt-3">
      <div className="grid grid-cols-5 gap-1.5">
        {stages.map((s, i) => {
          const Icon = s.icon;
          return (
            <div key={s.id} className="flex flex-col items-center gap-1">
              <div className="flex w-full items-center">
                {/* Connector line before the node (skip for the first) */}
                <div
                  className={`h-px flex-1 ${
                    i === 0
                      ? "bg-transparent"
                      : stages[i - 1].state === "done"
                        ? "bg-emerald-400/50"
                        : "bg-border/50"
                  }`}
                />
                <div
                  data-testid={`pipeline-step-${s.id}`}
                  data-state={s.state}
                  className={`relative flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    s.state === "done"
                      ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                      : s.state === "active"
                        ? "border-amber-400/60 bg-amber-400/15 text-amber-300"
                        : "border-border bg-card text-muted-foreground/50"
                  }`}
                >
                  <AnimatePresence mode="wait">
                    {s.state === "done" ? (
                      <motion.span
                        key="done"
                        initial={{ scale: 0.4, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        className="flex"
                      >
                        <CheckCircle2 className="size-3.5" />
                      </motion.span>
                    ) : (
                      <motion.span
                        key={s.state}
                        initial={{ scale: 0.6, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        className="flex"
                      >
                        <Icon
                          className={`size-3.5 ${
                            s.state === "active" ? "animate-pulse" : ""
                          }`}
                        />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </div>
                {/* Connector line after the node (skip for the last) */}
                <div
                  className={`h-px flex-1 ${
                    i === stages.length - 1
                      ? "bg-transparent"
                      : s.state === "done"
                        ? "bg-emerald-400/50"
                        : "bg-border/50"
                  }`}
                />
              </div>
              <p
                className={`text-[8px] font-extrabold uppercase tracking-wider ${
                  s.state === "done"
                    ? "text-emerald-300"
                    : s.state === "active"
                      ? "text-amber-300"
                      : "text-muted-foreground/60"
                }`}
              >
                {s.label}
              </p>
              <p className="max-w-full truncate text-center text-[8px] leading-3 text-muted-foreground/70">
                {s.caption}
              </p>
            </div>
          );
        })}
      </div>
      <p
        data-testid="pipeline-status"
        className="mt-2 text-center text-[9px] leading-3.5 text-muted-foreground/80"
      >
        {status}
      </p>
    </div>
  );
}
