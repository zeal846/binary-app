import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { BandStats, BoosterBand, BreakerState } from "@/lib/booster";
import { BAND_LABEL } from "@/lib/booster";
import { AGENT_PROFILES } from "@/lib/signal-engine";
import { Activity, BrainCircuit, Lock, ShieldAlert, Unlock } from "lucide-react";
import { useEffect, useState } from "react";

/** One adaptive agent weight row for display. */
export interface BoosterWeightRow {
  name: string;
  weight: number;
}


export function BoosterCard({
  enabled,
  minBand,
  weights,
  bandStats,
  breaker,
}: {
  enabled: boolean;
  minBand: BoosterBand;
  weights: BoosterWeightRow[];
  bandStats: BandStats[];
  breaker: BreakerState;
}) {
  // Wall clock for the cooldown badge — advanced by a timer, so no clock is
  // ever read while rendering (react-hooks/purity).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  const notable = [...weights]
    .filter((w) => w.weight !== 1)
    .sort((a, b) => Math.abs(b.weight - 1) - Math.abs(a.weight - 1))
    .slice(0, 8);
  const cooling = breaker.coolUntil > now;
  const coolMinLeft = cooling
    ? Math.max(1, Math.ceil((breaker.coolUntil - now) / 60_000))
    : 0;

  return (
    <Card className="border-border/60">
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm font-bold">
          <BrainCircuit className="size-4 text-amber-400" />
          Win-Rate Booster
          <Badge
            className={`text-[10px] font-bold ${
              enabled
                ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                : "border-border bg-muted text-muted-foreground"
            }`}
          >
            {enabled ? "ACTIVE" : "OFF"}
          </Badge>
          {enabled && (
            <Badge className="border-amber-400/30 bg-amber-400/10 text-[10px] font-bold text-amber-300">
              MIN BAND · {BAND_LABEL[minBand].toUpperCase()}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-3">
        {/* Realized band lock */}
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <Lock className="size-3" /> Realized band lock
          </p>
          <div className="space-y-2">
            {bandStats.map((b) => (
              <div key={b.band} className="rounded-lg border border-border/60 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold">{b.label}</span>
                  {b.unlocked ? (
                    <Unlock className="size-3 text-emerald-400" />
                  ) : (
                    <Lock className="size-3 text-rose-400" />
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>{b.trades} settled</span>
                  <span
                    className={
                      b.winRate >= 70
                        ? "font-bold text-emerald-400"
                        : b.winRate >= 50
                          ? "font-bold text-amber-400"
                          : "font-bold text-rose-400"
                    }
                  >
                    {b.trades ? `${b.winRate.toFixed(0)}% wins` : "no data"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Circuit breaker */}
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <ShieldAlert className="size-3" /> Loss-streak breaker
          </p>
          <div className="space-y-2 rounded-lg border border-border/60 p-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Streak</span>
              <span className={`font-mono font-bold ${breaker.consecutiveLosses >= 2 ? "text-rose-400" : ""}`}>
                {breaker.consecutiveLosses} loss{breaker.consecutiveLosses === 1 ? "" : "es"}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">Trips</span>
              <span className="font-mono font-bold">{breaker.trips}</span>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">State</span>
              {cooling ? (
                <Badge className="border-rose-400/30 bg-rose-400/10 text-[10px] font-bold text-rose-300">
                  COOLDOWN · {coolMinLeft}m
                </Badge>
              ) : breaker.rearmBand ? (
                <Badge className="border-amber-400/30 bg-amber-400/10 text-[10px] font-bold text-amber-300">
                  RE-ARM · 90%+
                </Badge>
              ) : (
                <Badge className="border-emerald-400/30 bg-emerald-400/10 text-[10px] font-bold text-emerald-300">
                  ARMED
                </Badge>
              )}
            </div>
            <p className="text-[10px] leading-snug text-muted-foreground">
              3 losses in a row → 5-min standby, then only a 90%+ signal re-arms execution. A win resets.
            </p>
          </div>
        </div>

        {/* Adaptive agent weights */}
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <Activity className="size-3" /> Adaptive agent weights
          </p>
          {notable.length === 0 ? (
            <p className="rounded-lg border border-border/60 p-2 text-[11px] text-muted-foreground">
              All {AGENT_PROFILES.filter((p) => p.name !== "NEURAL_NETWORK").length} learnable agents at the 1.0×
              baseline — weights move only when settled history proves an agent above or below the coin-flip line.
            </p>
          ) : (
            <div className="space-y-2 rounded-lg border border-border/60 p-2">
              {notable.map((w) => (
                <div key={w.name}>
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-mono font-bold">{w.name}</span>
                    <span className={w.weight > 1 ? "font-bold text-emerald-400" : "font-bold text-rose-400"}>
                      {w.weight.toFixed(2)}×
                    </span>
                  </div>
                  <Progress
                    value={(Math.abs(w.weight - 1) / 1) * 100}
                    className="mt-0.5 h-1"
                  />
                </div>
              ))}
              <p className="text-[10px] leading-snug text-muted-foreground">
                Realized accuracy per agent (Laplace-smoothed), 0.5×–2.0×. Proven agents vote louder.
              </p>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
