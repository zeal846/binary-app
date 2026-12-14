import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { ArrowDownRight, ArrowUpRight, Clock3, Minus, Send } from "lucide-react";

/**
 * Telegram Verdict — the Telegram NLP signal copier's verdict, drawn as its
 * own telegramic clock face. The hour hand points to BUY (right, emerald) or
 * SELL (left, rose); a HOLD leaves both hands at 12 (amber). The strength
 * number is the parser's calibrated confidence. Independent of the agent
 * board — this is the Telegram channel read.
 */
export function TelegramVerdictPanel({ t }: { t: TradingTerminal }) {
  const bot = t.botResults?.["TELEGRAM_NLP"] ?? null;
  const ts = t.telegramSignal;
  const direction =
    (bot?.direction as "BUY" | "SELL" | "HOLD" | undefined) ??
    (ts?.direction as "BUY" | "SELL" | "HOLD" | undefined) ??
    "HOLD";
  const strength = bot?.confidence ?? ts?.confidence ?? 0;
  const source = bot?.source ?? ts?.sourceChannel ?? "telegram-channels";
  const asset = ts?.asset ?? t.pair;
  const timeframe = ts?.timeframe ?? t.timeframe?.label;

  const buy = direction === "BUY";
  const sell = direction === "SELL";
  const accent = buy ? "#10b981" : sell ? "#f43f5e" : "#f59e0b";

  // Hour hand angle: BUY → +60°, SELL → -60°, HOLD → 0°.
  const hourAngle = buy ? 60 : sell ? -60 : 0;
  // Minute hand angle: strength 0-100 maps to 0..360°.
  const minuteAngle = (strength / 100) * 360;

  return (
    <Card data-testid="telegram-verdict-panel" className="border-sky-500/30 shadow-none bg-sky-500/[0.03]">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Send className="size-4 text-sky-400" />
            Telegram Verdict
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
          {asset ?? "Gold OTC"} · {timeframe ?? "1m"} · telegram read
        </p>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-center">
          <svg viewBox="0 0 160 160" className="h-36 w-36">
            {/* Clock face */}
            <circle
              cx={80}
              cy={80}
              r={74}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.2}
              strokeWidth={2}
            />
            {/* Hour markers */}
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(
              (a) => {
                const rad = (a * Math.PI) / 180;
                return (
                  <line
                    key={a}
                    x1={80 + 66 * Math.sin(rad)}
                    y1={80 - 66 * Math.cos(rad)}
                    x2={80 + 72 * Math.sin(rad)}
                    y2={80 - 72 * Math.cos(rad)}
                    stroke="currentColor"
                    strokeOpacity={0.4}
                    strokeWidth={1.5}
                  />
                );
              },
            )}
            {/* BUY/SELL labels at 3 and 9 o'clock */}
            <text
              x={140}
              y={84}
              textAnchor="middle"
              fontSize={9}
              fontWeight={700}
              fill="#10b981"
              fillOpacity={0.85}
            >
              BUY
            </text>
            <text
              x={20}
              y={84}
              textAnchor="middle"
              fontSize={9}
              fontWeight={700}
              fill="#f43f5e"
              fillOpacity={0.85}
            >
              SELL
            </text>
            {/* Hour hand (direction) */}
            <g transform={`rotate(${hourAngle} 80 80)`}>
              <line
                x1={80}
                y1={80}
                x2={80}
                y2={40}
                stroke={accent}
                strokeWidth={4}
                strokeLinecap="round"
              />
            </g>
            {/* Minute hand (strength) */}
            <g transform={`rotate(${minuteAngle} 80 80)`}>
              <line
                x1={80}
                y1={80}
                x2={80}
                y2={24}
                stroke="#38bdf8"
                strokeWidth={2}
                strokeLinecap="round"
                strokeOpacity={0.8}
              />
            </g>
            <circle cx={80} cy={80} r={5} fill={accent} fillOpacity={0.9} />
            {/* Centre strength */}
            <text
              x={80}
              y={108}
              textAnchor="middle"
              fontSize={12}
              fontWeight={800}
              fill={accent}
            >
              {strength}%
            </text>
          </svg>
        </div>
        <div className="mt-1 flex items-center justify-center gap-1.5 text-[9px] text-muted-foreground">
          <Clock3 className="size-3" />
          <span className="truncate max-w-[180px]">{source}</span>
        </div>
        {bot?.holdReason && direction === "HOLD" && (
          <p className="mt-2 text-center text-[9px] text-muted-foreground/70">
            {bot.holdReason}
          </p>
        )}
        {bot && (
          <div className="mt-2 flex items-center justify-between rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5 text-[9px] text-muted-foreground">
            <span>
              Win rate{" "}
              <b className="font-mono text-foreground">{bot.winRate}%</b>
            </span>
            <span>{bot.totalTrades} trades</span>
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