import type { BotId, BotResult } from "@/lib/bots";

/**
 * The three autonomous bot cards. One row per bot, all fed by the result the
 * terminal already computed for this cycle — no extra bot run, no extra clock
 * read. Each row shows the bot's own direction, confidence, win rate, trade
 * gate (GATE) and the bull/bear clock gate (CLOCK) as two separate chips.
 */
export interface BotCardsProps {
  results?: Record<BotId, BotResult | null> | null;
  scanMode: "dissemble" | "ensemble";
}

interface RowStyle {
  label: string;
  icon: string;
  text: string;
  border: string;
  bg: string;
}

const ROWS: { id: BotId; style: RowStyle }[] = [
  {
    id: "TELEGRAM_NLP",
    style: {
      label: "TELEGRAM_NLP",
      icon: "📡",
      text: "text-cyan-400",
      border: "border-cyan-500/30",
      bg: "bg-cyan-500/5",
    },
  },
  {
    id: "NEURAL_NETWORK",
    style: {
      label: "NEURAL_NETWORK",
      icon: "🧠",
      text: "text-purple-400",
      border: "border-purple-500/30",
      bg: "bg-purple-500/5",
    },
  },
  {
    id: "AI_AGENT",
    style: {
      label: "AI_AGENT",
      icon: "⚡",
      text: "text-amber-400",
      border: "border-amber-500/30",
      bg: "bg-amber-500/5",
    },
  },
];

export function BotCards({ results, scanMode }: BotCardsProps) {
  return (
    <div className="rounded-lg border border-border/60 bg-card/60 p-3">
      <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        🤖 3 Autonomous Trading Bots
      </p>
      <div className="space-y-2">
        {ROWS.map(({ id, style }) => {
          const bot = results?.[id];
          if (!bot) return null;
          return (
            <div
              key={id}
              className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 ${style.border} ${style.bg}`}
            >
              <div className="flex shrink-0 items-center gap-1.5">
                <span className={`text-[9px] font-bold ${style.text}`}>
                  {style.icon} {style.label}
                </span>
                <span className={`inline-flex items-center rounded px-1 py-0.5 text-[8px] font-bold ${
                  bot.direction === "BUY" ? "bg-emerald-500/20 text-emerald-400" :
                  bot.direction === "SELL" ? "bg-red-500/20 text-red-400" :
                  "bg-zinc-500/20 text-zinc-400"
                }`}>
                  {bot.direction === "BUY" ? "🟢 BUY" :
                   bot.direction === "SELL" ? "🔴 SELL" : "⏸️ HOLD"}
                </span>
                {id === "AI_AGENT" && (
                  <span className="rounded bg-zinc-500/20 px-1 py-0.5 text-[7px] font-bold text-zinc-400">
                    {scanMode === "dissemble" ? "DISSEMBLE (default)" : "ENSEMBLE"}
                  </span>
                )}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[8px] text-muted-foreground">
                <span>Conf: <span className="font-bold text-foreground">{bot.confidence}%</span></span>
                <span>Win: <span className={`font-bold ${bot.winRate >= 60 ? "text-emerald-400" : bot.winRate >= 50 ? "text-amber-400" : "text-red-400"}`}>{bot.winRate}%</span></span>
                <span>{bot.totalTrades} trades</span>
                <span className={`rounded px-1 py-0.5 text-[7px] font-bold ${bot.gateCleared ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
                  {bot.gateOn ? (bot.gateCleared ? "GATE ✓" : "GATE ✗") : "GATE OFF"}
                </span>
                {bot.clockHeld && (
                  <span
                    className="rounded bg-amber-500/20 px-1 py-0.5 text-[7px] font-bold text-amber-400"
                    title={bot.clockReason}
                  >
                    CLOCK ✗
                  </span>
                )}
                {bot.holdReason && (
                  <span
                    className="max-w-[140px] truncate text-[7px] text-muted-foreground/60"
                    title={bot.holdReason}
                  >
                    {bot.holdReason}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
