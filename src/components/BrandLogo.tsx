import { cn } from "@/lib/utils";
import { Coins } from "lucide-react";

/**
 * Single source of truth for the BINARY AI brand mark — the amber-gradient
 * coin tile with the optional "BINARY AI" wordmark. Used on the landing nav,
 * auth page, dashboard top bar and logo dropdown so the mark stays identical
 * everywhere it appears.
 */
export function BrandLogo({
  tileClassName = "size-9",
  rounded = "rounded-lg",
  iconClassName = "size-5",
  withWordmark = false,
  wordmarkClassName = "text-sm",
  stacked = false,
  subtitle,
}: {
  /** Tailwind size class for the coin tile, e.g. "size-9". */
  tileClassName?: string;
  /** Corner radius for the tile, e.g. "rounded-lg". */
  rounded?: string;
  /** Tailwind size class for the coin icon, e.g. "size-5". */
  iconClassName?: string;
  /** Render the "BINARY AI" wordmark next to (or below) the tile. */
  withWordmark?: boolean;
  /** Tailwind size class for the wordmark text, e.g. "text-sm". */
  wordmarkClassName?: string;
  /** Stack the wordmark below the tile (column) instead of beside it. */
  stacked?: boolean;
  /** Optional small caption under the wordmark (e.g. "Binary Terminal"). */
  subtitle?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2",
        stacked && "flex-col gap-1.5",
      )}
    >
      <span
        className={cn(
          "flex items-center justify-center bg-gradient-to-br from-amber-300 to-amber-500 text-[#1a1405] shadow-lg shadow-amber-500/20",
          rounded,
          tileClassName,
        )}
      >
        <Coins className={iconClassName} />
      </span>
      {withWordmark && (
        <span
          className={cn(
            "flex flex-col leading-tight",
            stacked && "items-center text-center",
          )}
        >
          <span
            className={cn("font-extrabold tracking-wide", wordmarkClassName)}
          >
            BINARY <span className="text-amber-400">AI</span>
          </span>
          {subtitle && (
            <span className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
