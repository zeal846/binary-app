import { useId } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { Bot, Minus, ArrowUpRight, ArrowDownRight } from "lucide-react";

/**
 * AI-Agent Consensus — the 17-agent board's own verdict, drawn in a
 * peculiar diamond (rotated-square) gauge. The diamond fills from the bottom
 * for SELL (rose) and from the top for BUY (emerald); a HOLD leaves it empty
 * (amber). The number in the centre is the measured strength (0-100). This
 * panel is the agent board's read, separate from the neural arch above.
 */
export function AiAgentConsensusPanel({ t }: { t: TradingTerminal }) {
  // Unique per-instance clip id so multiple panels never share one clipPath.
  const clipId = `ai-agent-diamond-clip-${useId()}`;
  const bot = t.botResults?.["AI_AGENT"] ?? null;
  const sig = t.signal;
  const direction =
    (bot?.direction as "BUY" | "SELL" | "HOLD" | undefined) ??
    (sig?.direction as "BUY" | "SELL" | "HOLD" | undefined) ??
    "HOLD";
  const strength = bot?.confidence ?? sig?.consensus ?? 0;
  const dissent = sig?.dissent ?? 0;
  const agents = sig?.agents?.length ?? 0;

  const buy = direction === "BUY";
  const sell = direction === "SELL";
  const fill = buy ? "#10b981" : sell ? "#f43f5e" : "#f59e0b";

  // Fill height of the diamond (0-100%).
  const fillPct = Math.max(0, Math.min(100, strength));
  // BUY fills from the top, SELL from the bottom; HOLD stays empty.
  const fillY = buy ? 0 : 100 - fillPct;

  return (
    <Card data-testid="ai-agent-consensus-panel" className="border-amber-500/30 shadow-none bg-amber-500/[0.03]">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Bot className="size-4 text-amber-400" />
            AI-Agent Consensus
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
          {t.pair ?? "Gold OTC"} · {t.timeframe?.label ?? "1m"} · agent board
        </p>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-center">
          <div className="relative h-32 w-32">
            <svg viewBox="0 0 100 100" className="h-full w-full">
              {/* Diamond outline */}
              <polygon
                points="50,4 96,50 50,96 4,50"
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.25}
                strokeWidth={2}
              />
              {/* Fill clip region */}
              <defs>
                <clipPath id={clipId}>
                  <polygon points="50,4 96,50 50,96 4,50" />
                </clipPath>
              </defs>
              {/* Fill bar: BUY fills from the top, SELL from the bottom */}
              <rect
                x={0}
                y={fillY}
                width={100}
                height={fillPct}
                fill={fill}
                fillOpacity={0.35}
                clipPath={`url(#${clipId})`}
              />
              {/* Centre strength */}
              <text
                x={50}
                y={52}
                textAnchor="middle"
                fontSize={18}
                fontWeight={800}
                fill={fill}
              >
                {strength}%
              </text>
              <text
                x={50}
                y={66}
                textAnchor="middle"
                fontSize={8}
                fontWeight={700}
                fill="currentColor"
                fillOpacity={0.6}
              >
                strength
              </text>
            </svg>
          </div>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-1.5 text-[9px] text-muted-foreground">
          <div className="rounded-lg border border-border/60 bg-card/60 px-2 py-1.5 text-center">
            <p className="uppercase tracking-wider">Agents</p>
            <p className="font-mono font-bold text-foreground">{agents}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-card/60 px-2 py-1.5 text-center">
            <p className="uppercase tracking-wider">Dissent</p>
            <p className="font-mono font-bold text-foreground">{dissent}%</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-card/60 px-2 py-1.5 text-center">
            <p className="uppercase tracking-wider">Gate</p>
            <p
              className={`font-mono font-bold ${
                bot?.gateCleared ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {bot?.gateOn ? (bot.gateCleared ? "✓" : "✗") : "OFF"}
            </p>
          </div>
        </div>
        {bot?.holdReason && direction === "HOLD" && (
          <p className="mt-2 text-center text-[9px] text-muted-foreground/70">
            {bot.holdReason}
          </p>
        )}
      </CardContent>
    </Card>
  );
}