/* eslint-disable react-refresh/only-export-components */
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import type { ReactNode } from "react";

/** Tone helper: positive → emerald, negative → rose. */
export const up = (v: number) => (v >= 0 ? "text-emerald-400" : "text-rose-400");

/** Compact metric card used across the analytics grid. */
export function StatCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: string;
  icon: ReactNode;
  tone?: string;
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardContent className="flex items-center gap-3 p-3.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
          {icon}
        </div>
        <div className="min-w-0">
          <p className="truncate text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
            {label}
          </p>
          <p className={`truncate text-sm font-extrabold tabular-nums ${tone ?? ""}`}>{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}
