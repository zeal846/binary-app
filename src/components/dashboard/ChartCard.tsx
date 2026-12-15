import { CandleChart } from "@/components/trading/CandleChart";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TIMEFRAMES, TRADE_PAIR } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatCountdown, formatPrice } from "@/lib/trading-utils";
import { resolveFeedState, statusChip } from "./shared";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Coins,
  Sparkles,
} from "lucide-react";

/** OTC candle chart card with timeframe selector and live status. */
export function ChartCard({ t }: { t: TradingTerminal }) {
  const lastClose = t.candles.length > 0 ? t.candles[t.candles.length - 1].close : 0;
  const prevClose = t.candles.length > 1 ? t.candles[t.candles.length - 2].close : lastClose;
  const change = lastClose - prevClose;
  const changePct = prevClose !== 0 ? (change / prevClose) * 100 : 0;
  const up = change >= 0;
  const chip = statusChip(t);
  const countdown = t.openTrade ? t.openTrade.settleAt - t.now : t.cycleAt - t.now;
  const countdownLabel = t.openTrade ? "Settlement in" : "Next analysis in";
  // Market trade feed badge — the truth about what the terminal is trading,
  // shared with the account strip so every surface (operator + subscriber)
  // shows the same honest label. SIMULATED only in demo mode before the
  // broker match; DEMO only in demo mode after the match; LIVE whenever the
  // live account's real feed is on (amber until the live balance is matched;
  // UNSYNCED only if the feed is manually offline). Auto-flips the moment the
  // sync lands, with no reload.
  const feedBadge = resolveFeedState(t);

  return (
    <Card className="overflow-hidden border-border/70 shadow-none">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
            <Coins className="size-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">{t.pair ?? TRADE_PAIR}</CardTitle>
              <Badge variant="secondary" className="text-[10px] font-bold">
                OTC · BINARY
              </Badge>
              <Badge
                title={feedBadge.hint}
                className={`text-[10px] font-bold ${feedBadge.tone}`}
              >
                {feedBadge.label === "SIMULATED FEED" ? (
                  <Sparkles className="size-3" />
                ) : (
                  <Activity className="size-3" />
                )}{" "}
                {feedBadge.label}
              </Badge>
            </div>
            <div className="mt-1 flex items-center gap-2 text-sm">
              <span className="font-bold tabular-nums">{formatPrice(lastClose)}</span>
              <span
                className={`flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                  up ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
                {up ? "+" : ""}
                {change.toFixed(2)} ({up ? "+" : ""}
                {changePct.toFixed(2)}%)
              </span>
            </div>
          </div>
        </div>

        {/* Timeframes */}
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-border bg-card p-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.id}
              type="button"
              onClick={() => t.changeTimeframe(tf.id)}
              className={`rounded-md px-2.5 py-1.5 text-[11px] font-bold tracking-wide transition-colors ${
                t.timeframeId === tf.id
                  ? "bg-amber-500/15 text-amber-300"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </CardHeader>

      <CardContent className="p-4">
        {/* status bar */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className={`flex items-center gap-2 rounded-full border px-2.5 py-1 font-bold uppercase tracking-wider ${chip.ring}`}>
            <span className={`size-1.5 rounded-full ${chip.dot} ${chip.pulse ? "animate-pulse" : ""}`} />
            {chip.label}
          </div>
          <div className="flex items-center gap-4 text-muted-foreground">
            <span>
              {countdownLabel}{" "}
              <b className="font-mono text-foreground tabular-nums">
                {formatCountdown(countdown)}
              </b>
            </span>
            <span>
              Payout{" "}
              <b className="font-mono text-amber-300">~{t.payoutPct}%</b>
            </span>
            {t.signal && (
              <span className="hidden md:inline">
                Consensus{" "}
                <b
                  className={`font-mono tabular-nums ${
                    t.signal.consensus >= t.threshold
                      ? "text-emerald-400"
                      : "text-amber-300"
                  }`}
                >
                  {t.signal.consensus}%
                </b>
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border/60 bg-gradient-to-b from-black/20 to-transparent p-2">
          <CandleChart candles={t.candles} height={300} />
        </div>
      </CardContent>
    </Card>
  );
}
