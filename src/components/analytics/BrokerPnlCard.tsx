import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { SessionStats } from "@/lib/terminal-stats";
import { formatUsd } from "@/lib/trading-utils";
import { Coins } from "lucide-react";

export interface BrokerPnlRow extends SessionStats {
  broker: string;
  label: string;
}

/**
 * Session P&L by broker — each broker's settled net, trade count and win rate
 * for the current session, sorted best-first. Pure presentational: rows come
 * from the sessionPnlByBroker pure helper, so this renders with zero mocks.
 */
export function BrokerPnlCard({ rows }: { rows: BrokerPnlRow[] }) {
  const netTotal = rows.reduce((s, r) => s + r.net, 0);
  return (
    <Card className="border-border/70 shadow-none" data-testid="broker-pnl-card">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between gap-2 text-sm">
          <span className="flex items-center gap-2">
            <Coins className="size-4 text-amber-400" /> Session P&L by broker
          </span>
          <span
            className={`font-mono text-xs font-bold tabular-nums ${
              netTotal > 0
                ? "text-emerald-400"
                : netTotal < 0
                  ? "text-rose-400"
                  : "text-muted-foreground"
            }`}
          >
            {formatUsd(netTotal, { sign: true })}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent
        className="flex flex-col gap-2"
        data-testid="broker-pnl-rows"
      >
        {rows.length ? (
          rows.map((r) => (
            <div
              key={r.broker}
              className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-2.5 py-2 text-[11px]"
            >
              <span className="min-w-0 truncate font-bold">{r.label}</span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {r.count} {r.count === 1 ? "trade" : "trades"} ·{" "}
                {Math.round(r.winRate)}%
              </span>
              <span
                className={`shrink-0 font-mono font-bold tabular-nums ${
                  r.net > 0
                    ? "text-emerald-400"
                    : r.net < 0
                      ? "text-rose-400"
                      : "text-muted-foreground"
                }`}
              >
                {formatUsd(r.net, { sign: true })}
              </span>
            </div>
          ))
        ) : (
          <p className="text-[10px] text-muted-foreground/70">
            No settled trades this session — start the machine to build the
            per-broker P&amp;L breakdown.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
