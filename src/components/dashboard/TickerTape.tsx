import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { MARKET_SESSIONS, getActiveSessionIds } from "@/lib/market-sessions";
import { clockTime, formatPrice } from "@/lib/trading-utils";
import { motion } from "framer-motion";
import { Activity, Globe2 } from "lucide-react";
import { useMemo } from "react";

// ---------------------------------------------------------------------------
// Streaming price ticker — marquee of the latest market ticks + live sessions
// ---------------------------------------------------------------------------

export function TickerTape({ t }: { t: TradingTerminal }) {
  const activeIds = useMemo(() => getActiveSessionIds(t.now), [t.now]);
  const active = MARKET_SESSIONS.filter((s) => activeIds.includes(s.id));
  const ticks = useMemo(() => t.candles.slice(-22), [t.candles]);
  const items = ticks.map((c, i) => {
    const prev = ticks[i - 1]?.close ?? c.open;
    return { time: c.time, price: c.close, d: c.close - prev };
  });
  const content = [...items, ...items];
  const dur = Math.max(28, content.length * 1.5);

  // Live volatility regime — the same ratio the machine's adaptive guards use.
  const vol = t.volatilityRatio ?? 1;
  const volTone =
    vol > 1.15 ? "text-rose-400" : vol < 0.85 ? "text-emerald-400" : "text-amber-400";
  const volLabel = vol > 1.15 ? "Choppy" : vol < 0.85 ? "Calm" : "Normal";

  return (
    <div className="flex items-stretch overflow-hidden rounded-lg border border-border/60 bg-card/60">
        <div className="z-10 hidden items-center gap-2 border-r border-border/60 bg-card px-3 py-1.5 sm:flex">
          <Globe2 className="size-3.5 text-amber-400" />
          <div className="leading-tight">
            <p className="text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground">
              Sessions
            </p>
            <p className="text-[11px] font-bold tabular-nums">
              {active.length ? active.map((s) => s.abbrev).join(" · ") : "MARKET CLOSED"}
            </p>
          </div>
        </div>
        <div
          data-testid="ticker-volatility"
          className="z-10 hidden items-center gap-2 border-r border-border/60 bg-card px-3 py-1.5 md:flex"
        >
          <Activity className={`size-3.5 ${volTone}`} />
          <div className="leading-tight">
            <p className="text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground">
              Volatility
            </p>
            <p className={`text-[11px] font-bold tabular-nums ${volTone}`}>
              {volLabel} · {vol.toFixed(2)}×
            </p>
          </div>
        </div>
        <div className="relative flex-1 overflow-hidden">
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-card/90 to-transparent" />
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-gradient-to-l from-card/90 to-transparent" />
          <motion.div
            className="flex w-max items-center gap-4 px-4 py-2"
            animate={{ x: ["0%", "-50%"] }}
            transition={{ repeat: Infinity, duration: dur, ease: "linear" }}
          >
            {content.map((it, i) => (
              <span
                key={`${it.time}-${i}`}
                className="flex items-center gap-2 font-mono text-[11px] tabular-nums"
              >
                <span className="text-muted-foreground/60">{clockTime(it.time)}</span>
                <span className="font-bold">{formatPrice(it.price)}</span>
                <span className={it.d >= 0 ? "text-emerald-400" : "text-rose-400"}>
                  {it.d >= 0 ? "▲" : "▼"}
                  {Math.abs(it.d).toFixed(2)}
                </span>
                <span className="text-border/70">•</span>
              </span>
            ))}
          </motion.div>
        </div>
    </div>
  );
}
