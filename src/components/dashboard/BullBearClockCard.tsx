import { Progress } from "@/components/ui/progress";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import {
  CLOCK_NEUTRAL_BAND,
  CLOCK_RISK_CAP,
  CLOCK_STRENGTH_FLOOR,
  clockGate,
} from "@/lib/signal-engine";
import { formatPrice } from "@/lib/trading-utils";
import {
  ArrowDownRight,
  ArrowUpRight,
  Clock3,
  Crosshair,
  Minus,
  ShieldAlert,
} from "lucide-react";

/** Seconds → m:ss (or s when under a minute). */
function holdLabel(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

/**
 * Bull/Bear clock — the terminal's signed market side.
 *
 * The dial reads −100 (full bear) … +100 (full bull) from the real candle
 * history of the ACTIVE pair + timeframe. The card shows:
 *
 *   • the pressure needle and the side (BULL / BEAR / NEUTRAL),
 *   • the absolute strength (0-100) of that side,
 *   • how long the side has held without a flip,
 *   • the reversal risk — how LATE the move is,
 *   • the working zone plus the wider support / resistance,
 *   • the exact gate verdict an entry on this side would receive.
 */
export function BullBearClockCard({ t }: { t: TradingTerminal }) {
  const clock = t.bullClock;
  const phase = clock?.phase ?? "NEUTRAL";
  const pressure = clock?.pressure ?? 0;
  const strength = clock?.strength ?? 0;
  const risk = clock?.reversalRisk ?? 0;
  const hold = clock?.holdSeconds ?? 0;

  const bull = phase === "BULL";
  const bear = phase === "BEAR";
  const tone = bull
    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
    : bear
      ? "border-rose-400/40 bg-rose-400/10 text-rose-300"
      : "border-amber-400/40 bg-amber-400/10 text-amber-300";

  // Gate verdict for the clock's own side — what an entry would get now.
  const gate =
    clock && (bull || bear)
      ? clockGate(clock, bull ? "BUY" : "SELL")
      : { ok: false, reason: clock?.reason ?? "Clock warming up." };

  // Needle geometry — pressure −100 … +100 maps to −90° … +90°.
  const cx = 100;
  const cy = 96;
  const r = 72;
  const angle = (Math.max(-100, Math.min(100, pressure)) / 100) * 90;
  const ticks = [-100, -50, 0, 50, 100].map((p) => {
    const a = ((180 - ((p + 100) / 200) * 180) * Math.PI) / 180;
    return {
      p,
      x1: cx + (r - 7) * Math.cos(a),
      y1: cy - (r - 7) * Math.sin(a),
      x2: cx + (r + 2) * Math.cos(a),
      y2: cy - (r + 2) * Math.sin(a),
    };
  });

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Clock3 className="size-4 text-amber-400" />
            Bull/Bear Clock
          </CardTitle>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${tone}`}
          >
            {bull ? (
              <ArrowUpRight className="size-2.5" />
            ) : bear ? (
              <ArrowDownRight className="size-2.5" />
            ) : (
              <Minus className="size-2.5" />
            )}
            {phase === "NEUTRAL" ? "no side" : phase}
          </span>
        </div>
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {t.pair ?? "Gold OTC"} · {t.timeframe?.label ?? "1m"} · signed pressure
        </p>
      </CardHeader>

      <CardContent>
        <div className="relative">
          <svg viewBox="0 0 200 118" className="w-full">
            {/* Bear half */}
            <path
              d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx} ${cy - r}`}
              stroke="#f43f5e"
              strokeOpacity={0.35}
              strokeWidth={10}
              fill="none"
              strokeLinecap="round"
            />
            {/* Bull half */}
            <path
              d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
              stroke="#10b981"
              strokeOpacity={0.35}
              strokeWidth={10}
              fill="none"
              strokeLinecap="round"
            />
            {/* Neutral band markers at ±15 */}
            {[-CLOCK_NEUTRAL_BAND, CLOCK_NEUTRAL_BAND].map((p) => {
              const a = ((180 - ((p + 100) / 200) * 180) * Math.PI) / 180;
              return (
                <line
                  key={p}
                  x1={cx + (r - 12) * Math.cos(a)}
                  y1={cy - (r - 12) * Math.sin(a)}
                  x2={cx + (r + 2) * Math.cos(a)}
                  y2={cy - (r + 2) * Math.sin(a)}
                  stroke="currentColor"
                  strokeOpacity={0.4}
                  strokeWidth={1.5}
                  strokeDasharray="2 2"
                />
              );
            })}
            {ticks.map((tk) => (
              <line
                key={tk.p}
                x1={tk.x1}
                y1={tk.y1}
                x2={tk.x2}
                y2={tk.y2}
                stroke="currentColor"
                strokeOpacity={0.45}
                strokeWidth={1.5}
              />
            ))}
            {/* Needle */}
            <g transform={`rotate(${angle} ${cx} ${cy})`}>
              <line
                x1={cx}
                y1={cy}
                x2={cx}
                y2={cy - r + 12}
                stroke={bull ? "#10b981" : bear ? "#f43f5e" : "#f59e0b"}
                strokeWidth={3}
                strokeLinecap="round"
              />
            </g>
            <circle cx={cx} cy={cy} r={5} fill="currentColor" fillOpacity={0.85} />
            <text
              x={cx - r + 4}
              y={cy - 2}
              textAnchor="start"
              fontSize={9}
              fontWeight={700}
              fill="#f43f5e"
              fillOpacity={0.8}
            >
              BEAR
            </text>
            <text
              x={cx + r - 4}
              y={cy - 2}
              textAnchor="end"
              fontSize={9}
              fontWeight={700}
              fill="#10b981"
              fillOpacity={0.8}
            >
              BULL
            </text>
          </svg>
        </div>

        {/* Readout sits BELOW the dial: the needle sweeps the top half, so a
            number placed inside the arc would be covered by it. */}
        <div className="-mt-3 flex items-baseline justify-center gap-2">
          <span
            className={`font-mono text-2xl font-extrabold tabular-nums ${
              bull ? "text-emerald-400" : bear ? "text-rose-400" : "text-amber-300"
            }`}
          >
            {pressure > 0 ? "+" : ""}
            {pressure}
          </span>
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground">
            signed pressure
          </span>
        </div>

        <div className="mt-1 flex items-center justify-between rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5 text-[10px]">
          <span className="flex items-center gap-1 text-muted-foreground">
            <Clock3 className="size-3" /> Held
            <b className="font-mono text-foreground">{holdLabel(hold)}</b>
          </span>
          <span className="flex items-center gap-1 text-muted-foreground">
            <ShieldAlert className="size-3" /> Late risk
            <b
              className={`font-mono ${
                risk > CLOCK_RISK_CAP ? "text-rose-400" : "text-foreground"
              }`}
            >
              {risk}%
            </b>
          </span>
        </div>

        <div className="mt-2">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
            <span>Absolute strength</span>
            <span className="font-mono tabular-nums">
              {strength}% / {CLOCK_STRENGTH_FLOOR}% floor
            </span>
          </div>
          <Progress
            value={strength}
            className="mt-1 h-1.5"
            indicatorClassName={bull ? "bg-emerald-500" : bear ? "bg-rose-500" : "bg-amber-500"}
          />
        </div>

        <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px]">
          <div className="rounded-lg border border-border/60 bg-card/60 px-2 py-1.5">
            <p className="uppercase tracking-wider text-muted-foreground">Support</p>
            <p className="font-mono font-bold tabular-nums">
              {formatPrice(clock?.support ?? 0)}
            </p>
          </div>
          <div className="rounded-lg border border-border/60 bg-card/60 px-2 py-1.5">
            <p className="uppercase tracking-wider text-muted-foreground">Resistance</p>
            <p className="font-mono font-bold tabular-nums">
              {formatPrice(clock?.resistance ?? 0)}
            </p>
          </div>
          <div className="col-span-2 flex items-center justify-between rounded-lg border border-border/60 bg-card/60 px-2 py-1.5">
            <span className="flex items-center gap-1 uppercase tracking-wider text-muted-foreground">
              <Crosshair className="size-3" /> Working zone
            </span>
            <span className="font-mono font-bold tabular-nums">
              {formatPrice(clock?.zoneLow ?? 0)} – {formatPrice(clock?.zoneHigh ?? 0)}
            </span>
          </div>
        </div>

        <p
          className={`mt-2 flex items-start gap-1 text-[10px] ${
            gate.ok ? "text-emerald-400" : "text-amber-300"
          }`}
        >
          <span className="font-extrabold uppercase tracking-wider">
            {bull ? "BUY" : bear ? "SELL" : "ENTRY"}
          </span>
          <span className="text-muted-foreground">
            {gate.ok
              ? "— clock agrees: this side is cleared for execution."
              : `— held: ${gate.reason ?? "clock has no side."}`}
          </span>
        </p>
      </CardContent>
    </Card>
  );
}
