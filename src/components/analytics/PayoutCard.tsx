import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ShieldCheck } from "lucide-react";

/** Payout % per timeframe with the guard explainer. */
export function PayoutCard({
  payoutRows,
  minPayout,
}: {
  payoutRows: { label: string; pct: number }[];
  minPayout: number;
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <ShieldCheck className="size-4 text-amber-400" /> Payout by timeframe
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {payoutRows.map((r) => (
          <div key={r.label} className="flex items-center gap-3">
            <span className="w-9 text-[11px] font-bold">{r.label}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border/40">
              <div
                className="h-full rounded-full bg-amber-500"
                style={{ width: `${r.pct}%` }}
              />
            </div>
            <span className="w-12 text-right font-mono text-[11px] font-bold tabular-nums text-amber-300">
              ~{r.pct}%
            </span>
          </div>
        ))}
        <div className="mt-1 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-2.5">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
            <ShieldCheck className="size-3" /> Payout guard
          </p>
          <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
            The terminal holds any trade below a{" "}
            <b className="text-foreground">{minPayout}%</b>{" "}
            minimum — short timeframes like 10s (~80%) may stay on standby
            until a longer expiry with a better payout clears the guard.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
