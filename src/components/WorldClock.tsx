import { Check, ChevronDown, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * World clock — a live time-zone clock that belongs in page headers.
 *
 * - Ticks every second and renders the current time in `HH:MM:SS` in the
 *   selected UTC offset (label e.g. `UTC`, `UTC+2`, `UTC-5`).
 * - Renders the active date in the `MON:DD:YYYY` format (e.g. `AUG:08:2026`).
 * - The offset control is a real dropdown button (the amber chip with the
 *   chevron arrow next to the clock). It opens a menu with the common
 *   offsets (+1, +2, +3, …) pinned at the top and every real UTC offset from
 *   −12 to +14 below. A portal-based menu (not a native select) is used so
 *   the list always opens reliably even inside backdrop-blur headers. The
 *   choice is persisted per device (localStorage) so it survives reloads and
 *   is shared across the landing, auth and terminal pages.
 */

const UTC_OFFSETS = Array.from({ length: 27 }, (_, i) => i - 12); // -12..+14
// UTC plus every positive offset — +1, +2, +3, … +12 are one click away in
// the dropdown arrow (the rest of the real offsets, negatives included, stay
// under "All offsets" below).
const COMMON_OFFSETS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const STORAGE_KEY = "binary-ai-tz-offset";
const MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

const pad = (n: number) => String(n).padStart(2, "0");

/** Human label for a UTC offset: `UTC`, `UTC+2`, `UTC-5`. */
export function utcOffsetLabel(offset: number) {
  if (offset === 0) return "UTC";
  return `UTC${offset > 0 ? "+" : ""}${offset}`;
}

/** Split a timestamp into time + date parts for a given UTC offset. */
export function worldClockParts(now: number, offset: number) {
  const d = new Date(now + offset * 3_600_000);
  return {
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    date: `${MONTHS[d.getUTCMonth()]}:${pad(d.getUTCDate())}:${d.getUTCFullYear()}`,
  };
}

function loadOffset(): number {
  if (typeof window === "undefined") return 0;
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= -12 && n <= 14 ? n : 0;
}

export function WorldClock({ className = "" }: { className?: string }) {
  const [offset, setOffset] = useState<number>(loadOffset);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(offset));
    } catch {
      // Private mode / storage disabled — the clock still works for this tab.
    }
  }, [offset]);

  const { time, date } = worldClockParts(now, offset);

  const renderOffsetItem = (o: number, keyPrefix: string) => (
    <DropdownMenuItem
      key={`${keyPrefix}-${o}`}
      onSelect={() => setOffset(o)}
      className="flex items-center justify-between"
    >
      <span className="font-mono text-xs font-bold">{utcOffsetLabel(o)}</span>
      {offset === o && <Check className="size-3.5 text-amber-400" />}
    </DropdownMenuItem>
  );

  return (
    <div
      data-testid="world-clock"
      className={cn(
        "flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-border/60 bg-card/80 px-2.5 py-1.5 backdrop-blur",
        className,
      )}
    >
      <Clock className="size-3.5 shrink-0 text-amber-400" />
      <div className="min-w-0 leading-tight">
        <p
          data-testid="world-clock-time"
          className="font-mono text-[11px] font-bold tabular-nums tracking-wide text-foreground"
        >
          {time}{" "}
          <span className="text-[9px] font-extrabold text-amber-400">
            {utcOffsetLabel(offset)}
          </span>
        </p>
        <p
          data-testid="world-clock-date"
          className="font-mono text-[9px] font-semibold tabular-nums tracking-widest text-muted-foreground"
        >
          {date}
        </p>
      </div>
      {/* The offset dropdown — the amber chip showing the active UTC label
          (UTC, UTC+1, UTC+2, …) with a chevron arrow. The arrow chip IS the
          trigger: clicking it (or the chevron) opens the offset menu. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="world-clock-offset"
            aria-label="UTC offset"
            title="Select UTC offset"
            className="flex h-6 w-16 cursor-pointer items-center justify-between gap-0.5 rounded-md border border-amber-400/25 bg-amber-400/10 pl-1.5 pr-1 font-mono text-[9px] font-extrabold text-amber-300 outline-none transition-colors hover:border-amber-400/60 hover:bg-amber-400/15 focus-visible:ring-1 focus-visible:ring-amber-400/60 data-[state=open]:border-amber-400/60 data-[state=open]:bg-amber-400/15"
          >
            <span className="truncate">{utcOffsetLabel(offset)}</span>
            <ChevronDown className="size-3 shrink-0 text-amber-300/80 transition-transform data-[state=open]:rotate-180" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="bottom" className="w-32">
          <DropdownMenuLabel className="text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground">
            Common
          </DropdownMenuLabel>
          {COMMON_OFFSETS.map((o) => renderOffsetItem(o, "common"))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground">
            All offsets
          </DropdownMenuLabel>
          {UTC_OFFSETS.map((o) => renderOffsetItem(o, "all"))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
