import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { ArrowDownRight, ArrowUpRight, Minus, Radar } from "lucide-react";

/**
 * Neural Arch Intelligence Consensus — the neural-architectural read of the
 * active pair and timeframe, drawn as its own pointer (needle) gauge. The
 * needle swings from SELL (left, rose) through HOLD (center, amber) to BUY
 * (right, emerald); its length is the measured strength (0-100). Independent
 * of the 17-agent board — this is the neural arch's own verdict.
 */
export function NeuralArchPanel({ t }: { t: TradingTerminal }) {
  const bot = t.botResults?.["NEURAL_NETWORK"] ?? null;
  const neuralAgent = (t.signal?.agents ?? []).find(
    (a) => a.name === "NEURAL_NETWORK",
  );
  const direction =
    bot?.direction ?? neuralAgent?.vote ?? ("HOLD" as "BUY" | "SELL" | "HOLD");
  const strength = bot?.confidence ?? neuralAgent?.confidence ?? 0;
  const holdReason = bot?.holdReason;

  const buy = direction === "BUY";
  const sell = direction === "SELL";
  const accent = buy ? "#10b981" : sell ? "#f43f5e" : "#f59e0b";

  // Needle angle: strength 0-100 maps to -80°..+80°, sign by direction.
  const angle =
    direction === "HOLD"
      ? 0
      : (strength / 100) * 80 * (buy ? 1 : -1);

  return (
    <Card data-testid="neural-arch-panel" className="border-violet-500/30 shadow-none bg-violet-500/[0.03]">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Radar className="size-4 text-violet-400" />
            Neural Arch Intelligence Consensus
          </CardTitle>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${
              buy
                ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                : sell
                  ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                  : "border-amber-400/30 bg-amber-400/10 text-amber-300"
            }`}
          >
            {buy ? (
              <ArrowUpRight className="size-2.5" />
            ) : sell ? (
              <ArrowDownRight className="size-2.5" />
            ) : (
              <Minus className="size-2.5" />
            )}
            {direction}
          </span>
        </div>
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {t.pair ?? "Gold OTC"} · {t.timeframe?.label ?? "1m"} · neural-arch
          read
        </p>
      </CardHeader>
      <CardContent>
        <div className="relative flex items-center justify-center">
          <svg viewBox="0 0 200 118" className="w-full max-w-[260px]">
            {/* SELL arc (left) */}
            <path
              d="M 20 100 A 80 80 0 0 1 100 20"
              stroke="#f43f5e"
              strokeOpacity={0.35}
              strokeWidth={10}
              fill="none"
              strokeLinecap="round"
            />
            {/* BUY arc (right) */}
            <path
              d="M 100 20 A 80 80 0 0 1 180 100"
              stroke="#10b981"
              strokeOpacity={0.35}
              strokeWidth={10}
              fill="none"
              strokeLinecap="round"
            />
            {/* Neutral tick at center top */}
            <line
              x1={100}
              y1={14}
              x2={100}
              y2={26}
              stroke="currentColor"
              strokeOpacity={0.5}
              strokeWidth={2}
            />
            {/* Pointer needle */}
            <g transform={`rotate(${angle} 100 100)`}>
              <line
                x1={100}
                y1={100}
                x2={100}
                y2={28}
                stroke={accent}
                strokeWidth={3}
                strokeLinecap="round"
              />
            </g>
            <circle cx={100} cy={100} r={6} fill={accent} fillOpacity={0.9} />
            <text
              x={24}
              y={112}
              textAnchor="start"
              fontSize={9}
              fontWeight={700}
              fill="#f43f5e"
              fillOpacity={0.85}
            >
              SELL
            </text>
            <text
              x={176}
              y={112}
              textAnchor="end"
              fontSize={9}
              fontWeight={700}
              fill="#10b981"
              fillOpacity={0.85}
            >
              BUY
            </text>
            <text
              x={100}
              y={14}
              textAnchor="middle"
              fontSize={8}
              fontWeight={700}
              fill="#f59e0b"
              fillOpacity={0.8}
            >
              HOLD
            </text>
          </svg>
        </div>
        <div className="-mt-2 flex items-baseline justify-center gap-2">
          <span className={`font-mono text-2xl font-extrabold tabular-nums ${buy ? "text-emerald-300" : sell ? "text-rose-300" : "text-amber-300"}`}>
            {strength}%
          </span>
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground">
            strength
          </span>
        </div>
        {holdReason && direction === "HOLD" && (
          <p className="mt-2 text-center text-[9px] text-muted-foreground/70">
            {holdReason}
          </p>
        )}
        {bot && (
          <div className="mt-2 flex items-center justify-between rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5 text-[9px] text-muted-foreground">
            <span>
              Win rate{" "}
              <b className="font-mono text-foreground">{bot.winRate}%</b>
            </span>
            <span>
              {bot.totalTrades} trades
            </span>
            <span
              className={`rounded px-1 py-0.5 text-[7px] font-bold ${
                bot.gateCleared
                  ? "bg-emerald-500/20 text-emerald-400"
                  : "bg-red-500/20 text-red-400"
              }`}
            >
              {bot.gateOn ? (bot.gateCleared ? "GATE ✓" : "GATE ✗") : "GATE OFF"}
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}