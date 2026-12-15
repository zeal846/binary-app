import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  CONFIDENCE_GUIDE,
  TIMEFRAMES,
  TRADE_PAIR,
  resolveConfidenceGate,
} from "@/convex/lib/constants";
import { formatUsd } from "@/lib/trading-utils";
import { AnimatePresence, motion } from "framer-motion";
import {
  BrainCircuit,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  MousePointerClick,
  Pause,
  Play,
  Target,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Structural settled-trade shape the playback needs (Convex docs fit this). */
export interface PlaybackTradeLike {
  _id: string;
  status: string;
  result: number;
  openedAt: number;
  expirySeconds: number;
  broker: string;
  direction: string;
  confidence: number;
  /** How the trade was executed — recorded at place time. */
  mode?: "auto" | "manual";
}

interface PipelinePlaybackProps {
  /** Chronologically sorted settled trades (recent window is replayed). */
  trades: PlaybackTradeLike[];
  /** Current settings doc — supplies the mode + guide-memory context. */
  settingsDoc: {
    mode?: "auto" | "manual";
    confidenceGate?: number;
    confidenceByBroker?: Record<string, number>;
    confidenceByTimeframe?: Record<string, number>;
  } | null;
  /** Persisted playback speed (0.5 | 1 | 2) — falls back to local state. */
  speed?: number;
  /** Persists a speed change — when absent the speed is local-only. */
  onSpeedChange?: (speed: number) => void;
}

const STAGES = [
  { id: "scan", label: "Scan", icon: BrainCircuit },
  { id: "guide", label: "Guide", icon: Target },
  { id: "mechanism", label: "Mechanism", icon: MousePointerClick },
  { id: "execute", label: "Execute", icon: Zap },
  { id: "settle", label: "Settle", icon: CheckCircle2 },
] as const;

/** Replays recent trades through the execution pipeline, one stage at a time. */
export function PipelinePlayback({
  trades,
  settingsDoc,
  speed: controlledSpeed,
  onSpeedChange,
}: PipelinePlaybackProps) {
  const recent = useMemo(() => trades.slice(-12), [trades]);

  const [index, setIndex] = useState(0);
  const [stage, setStage] = useState(0);
  const [playing, setPlaying] = useState(false);
  // Replay speed — 1× = 450ms per stage, 2× halves it, 0.5× doubles it.
  // Controlled from settings when provided; otherwise local-only.
  const [localSpeed, setLocalSpeed] = useState(1);
  const speed = controlledSpeed ?? localSpeed;
  const timerRef = useRef<number | null>(null);

  // Reset to the first trade when the window shrinks (filters change) — the
  // rules forbid resetting state in an effect, so clamp via a render-time
  // transition on the window length.
  const [prevLength, setPrevLength] = useState(recent.length);
  if (prevLength !== recent.length) {
    setPrevLength(recent.length);
    setIndex((i) => Math.min(i, Math.max(0, recent.length - 1)));
    setStage(0);
  }

  const stop = useCallback(() => {
    setPlaying(false);
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!playing) return;
    timerRef.current = window.setInterval(() => {
      setStage((s) => {
        if (s < STAGES.length - 1) return s + 1;
        // Stage finished → advance to the next trade (or stop at the end).
        setIndex((i) => {
          if (i >= recent.length - 1) {
            stop();
            return i;
          }
          return i + 1;
        });
        return 0;
      });
    }, 450 / speed);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [playing, recent.length, speed, stop]);

  const current = recent[index];
  const byBroker = settingsDoc?.confidenceByBroker;
  const byTimeframe = settingsDoc?.confidenceByTimeframe;
  const fallback =
    settingsDoc?.confidenceGate ?? CONFIDENCE_GUIDE[CONFIDENCE_GUIDE.length - 1];

  // Gate context for the current trade: resolve its (broker, timeframe) gate.
  const gate = current
    ? resolveConfidenceGate(
        current.broker,
        TIMEFRAMES.find((t) => t.seconds === current.expirySeconds)?.id ?? "",
        byBroker,
        byTimeframe,
        fallback,
      )
    : fallback;
  const passedGate = current ? current.confidence >= gate : false;

  const stageInfo = (idx: number) => {
    if (idx === stage) return { state: "active", caption: stageCaption(idx) };
    if (idx < stage) return { state: "done", caption: stageCaption(idx) };
    return { state: "idle", caption: stageCaption(idx) };
  };

  const stageCaption = (idx: number) => {
    if (!current) return "";
    switch (idx) {
      case 0:
        return `${current.confidence}% consensus`;
      case 1:
        return `${current.confidence >= gate ? "passed" : "below"} ≥${gate}%`;
      case 2:
        // Truthful mechanism: the trade records how it was executed. Legacy
        // trades without a recorded mode fall back to the current settings.
        if (current.mode) {
          return current.mode === "manual"
            ? "physical clicks"
            : "non-physical";
        }
        return settingsDoc?.mode === "manual" ? "physical clicks" : "non-physical";
      case 3:
        return current.direction;
      case 4:
        return current.status === "win" ? "WIN" : "LOSS";
      default:
        return "";
    }
  };

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Zap className="size-4 text-amber-400" /> Execution pipeline · session
          playback
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {recent.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-6">
            <p className="text-center text-xs text-muted-foreground/70">
              No settled trades yet — replay starts once the machine settles
              its first Gold OTC trade.
            </p>
          </div>
        ) : (
          <>
            {/* Pipeline stages — replayed live for the current trade */}
            <div className="grid grid-cols-5 gap-1.5">
              {STAGES.map((s, i) => {
                const info = stageInfo(i);
                const Icon = s.icon;
                return (
                  <div key={s.id} className="flex flex-col items-center gap-1">
                    <div
                      data-testid={`playback-stage-${s.id}`}
                      data-state={info.state}
                      className={`flex size-8 items-center justify-center rounded-full border transition-colors ${
                        info.state === "done"
                          ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                          : info.state === "active"
                            ? "border-amber-400/60 bg-amber-400/15 text-amber-300"
                            : "border-border bg-card text-muted-foreground/50"
                      }`}
                    >
                      <Icon
                        className={`size-4 ${
                          info.state === "active" ? "animate-pulse" : ""
                        }`}
                      />
                    </div>
                    <p
                      className={`text-[8px] font-extrabold uppercase tracking-wider ${
                        info.state === "done"
                          ? "text-emerald-300"
                          : info.state === "active"
                            ? "text-amber-300"
                            : "text-muted-foreground/60"
                      }`}
                    >
                      {s.label}
                    </p>
                    <p className="max-w-full truncate text-center text-[8px] leading-3 text-muted-foreground/70">
                      {info.caption}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Current trade detail */}
            <AnimatePresence mode="wait">
              <motion.div
                key={current._id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                  current.status === "win"
                    ? "border-emerald-400/25 bg-emerald-400/5"
                    : "border-rose-400/25 bg-rose-400/5"
                }`}
              >
                <span className="flex items-center gap-1.5 font-bold">
                  {current.direction} {TRADE_PAIR}
                  <span className="text-muted-foreground">
                    · {new Date(current.openedAt).toLocaleTimeString()}
                  </span>
                </span>
                <span className="flex items-center gap-2 font-mono font-bold tabular-nums">
                  <span
                    className={
                      current.status === "win"
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }
                  >
                    {current.status === "win" ? "WIN" : "LOSS"}{" "}
                    {formatUsd(current.result, { sign: true })}
                  </span>
                  <span className="text-muted-foreground">
                    {index + 1}/{recent.length}
                  </span>
                </span>
              </motion.div>
            </AnimatePresence>

            {/* Controls + trade scrubber — wraps on narrow screens */}
            <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              className="shrink-0"
              aria-label="Previous trade"
              disabled={index === 0}
                onClick={() => {
                  stop();
                  setIndex((i) => Math.max(0, i - 1));
                  setStage(0);
                }}
              >
                <ChevronLeft className="size-3.5" />
              </Button>
              <Button
                size="sm"
                aria-label={playing ? "Pause playback" : "Play playback"}
                onClick={() => {
                  if (playing) {
                    stop();
                  } else {
                    if (index >= recent.length - 1 && stage >= STAGES.length - 1) {
                      setIndex(0);
                      setStage(0);
                    }
                    setPlaying(true);
                  }
                }}
                className={
                  playing
                    ? "shrink-0 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    : "shrink-0 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                }
              >
                {playing ? (
                  <Pause className="size-3.5" />
                ) : (
                  <Play className="size-3.5" />
                )}
                {playing ? "Pause" : "Replay"}
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                className="shrink-0"
                aria-label="Next trade"
                disabled={index >= recent.length - 1}
                onClick={() => {
                  stop();
                  setIndex((i) => Math.min(recent.length - 1, i + 1));
                  setStage(0);
                }}
              >
                <ChevronRight className="size-3.5" />
              </Button>

              {/* Replay speed — 0.5× / 1× / 2× */}
              <div
                className="ml-auto flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-card p-0.5"
                aria-label="Replay speed"
              >
                {[0.5, 1, 2].map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-label={`Replay speed ${s}×`}
                    aria-pressed={speed === s}
                    onClick={() => {
                      stop();
                      setLocalSpeed(s);
                      onSpeedChange?.(s);
                    }}
                    className={`rounded-md px-1.5 py-0.5 text-[9px] font-bold tabular-nums transition-colors ${
                      speed === s
                        ? "bg-amber-500/15 text-amber-300"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    {s}×
                  </button>
                ))}
              </div>

              {/* Trade scrubber — win/loss dots (wraps under the controls on mobile) */}
              <div className="flex items-center gap-1">
                {recent.map((tr, i) => (
                  <button
                    key={tr._id}
                    type="button"
                    aria-label={`Trade ${i + 1} — ${
                      tr.status === "win" ? "win" : "loss"
                    }`}
                    onClick={() => {
                      stop();
                      setIndex(i);
                      setStage(0);
                    }}
                    className={`h-2 w-2 rounded-full transition-all ${
                      i === index
                        ? "scale-125 ring-2 ring-amber-400/50"
                        : tr.status === "win"
                          ? "bg-emerald-400/70 hover:bg-emerald-400"
                          : "bg-rose-400/70 hover:bg-rose-400"
                    }`}
                  />
                ))}
              </div>
            </div>

            <p className="text-[9px] leading-3.5 text-muted-foreground/60">
              Replays the last {recent.length} settled trades through the same
              pipeline the machine uses — consensus scan, guide gate, mechanism,
              execution and settlement. {passedGate ? "The current trade cleared" : "The current trade sat below"} the ≥{gate}% guide
              {passedGate ? "" : " and was held on standby"}.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
