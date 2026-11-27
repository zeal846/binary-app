import { Progress } from "@/components/ui/progress";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatUsd } from "@/lib/trading-utils";
import { AnimatePresence, motion } from "framer-motion";
import {
  CircleDollarSign,
  Coins,
  Gauge,
  History,
  RotateCcw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from "lucide-react";

/** Today's-session summary strip — P/L, wins/losses, win rate, payout vs
 *  guard, orders used, plus the guard-savings estimate and Reset today. */
export function PnlStrip({ t }: { t: TradingTerminal }) {
  const p = t.pnlToday;
  const up = p.net >= 0;
  const guardOn = t.payoutPct < t.minPayout;

  return (
    <div className="mx-auto max-w-[1600px] px-4 pt-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-widest text-muted-foreground">
          <CircleDollarSign className="size-3 text-amber-400" /> Today's session
        </p>
        <div className="flex items-center gap-2">
          {t.sessionLimitHit && (
            <span
              className={`flex items-center gap-1 rounded-full border px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider ${
                t.sessionLimitHit === "target"
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-rose-400/40 bg-rose-400/10 text-rose-300"
              }`}
            >
              {t.sessionLimitHit === "target" ? (
                <TrendingUp className="size-3" />
              ) : (
                <TrendingDown className="size-3" />
              )}
              {t.sessionLimitHit === "target" ? "Target reached" : "Stop hit"}
            </span>
          )}
          <button
            type="button"
            onClick={t.resetToday}
            title="Reset today's P&L, target/stop and the daily order budget from now"
            className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground transition-colors hover:border-amber-400/40 hover:bg-amber-400/10 hover:text-amber-300"
          >
            <RotateCcw className="size-3" /> Reset today
          </button>
        </div>
      </div>
      <div
        className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.06] px-3 py-1.5"
        title={`${t.guardSavings.holds} held setups × ${formatUsd(t.riskAmount)} risk — expected losses avoided at your win rate`}
      >
        <span className="flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-widest text-emerald-400">
          <ShieldCheck className="size-3" /> Guard savings
        </span>
        <span className="font-mono text-[11px] font-extrabold tabular-nums text-emerald-400">
          ≈ {formatUsd(t.guardSavings.expectedSaved)} · {t.guardSavings.holds} holds avoided
        </span>
      </div>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border/70 bg-border/50 sm:grid-cols-3 lg:grid-cols-6">
        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <CircleDollarSign className="size-3 text-amber-400" /> Today's P/L
          </p>
          <AnimatePresence mode="popLayout">
            <motion.p
              key={p.net}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.25 }}
              className={`mt-1 text-lg font-extrabold tabular-nums ${
                up ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              {formatUsd(p.net, { sign: true })}
            </motion.p>
          </AnimatePresence>
          <p className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            {p.count} settled today
          </p>
        </div>

        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <TrendingUp className="size-3 text-emerald-400" /> Wins
          </p>
          <p className="mt-1 text-lg font-extrabold tabular-nums text-emerald-400">
            {p.wins}
          </p>
          <p className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            won trades
          </p>
        </div>

        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <TrendingDown className="size-3 text-rose-400" /> Losses
          </p>
          <p className="mt-1 text-lg font-extrabold tabular-nums text-rose-400">
            {p.losses}
          </p>
          <p className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            lost trades
          </p>
        </div>

        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <Gauge className="size-3 text-amber-400" /> Win rate
          </p>
          <p className="mt-1 text-lg font-extrabold tabular-nums">
            {p.winRate.toFixed(0)}%
          </p>
          <Progress
            value={p.winRate}
            className="mt-1.5 h-1 bg-border/40"
            indicatorClassName={p.winRate >= 50 ? "bg-emerald-500" : "bg-rose-500"}
          />
        </div>

        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <Coins className="size-3 text-amber-400" /> Payout · {t.timeframe.label}
          </p>
          <p
            className={`mt-1 text-lg font-extrabold tabular-nums ${
              guardOn ? "text-rose-400" : "text-amber-300"
            }`}
          >
            ~{t.payoutPct}%
          </p>
          <p className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            guard ≥ {t.minPayout}%
          </p>
        </div>

        <div className="bg-card/80 p-3">
          <p className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground">
            <History className="size-3 text-amber-400" /> Orders today
          </p>
          <p
            className={`mt-1 text-lg font-extrabold tabular-nums ${
              t.dailyOrderBudgetEnabled !== false &&
              t.ordersToday >= t.dailyOrderLimit
                ? "text-rose-400"
                : "text-emerald-400"
            }`}
          >
            {t.ordersToday}
            <span className="text-xs font-bold text-muted-foreground">
              {t.dailyOrderBudgetEnabled === false ? "/∞" : `/${t.dailyOrderLimit}`}
            </span>
          </p>
          <p className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            {t.dailyOrderBudgetEnabled === false ? "unlimited today" : "executions used"}
          </p>
        </div>
      </div>
    </div>
  );
}
