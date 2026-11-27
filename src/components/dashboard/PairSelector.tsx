import { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, Check } from "lucide-react";
import {
  OTC_PAIRS,
  getPairConfig,
  type PairConfig,
} from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";

/**
 * PairSelector — a dropdown arrow at the top-right of the terminal panel
 * that lists all available OTC pairs. Selecting a pair updates the
 * persisted settings and re-routes the overlay bridge to the new pair.
 *
 * Gold OTC retains its original config (base price, payouts, timeframes).
 * All other pairs have their own dynamic config.
 */
export function PairSelector({ t }: { t: TradingTerminal }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pairId = t.settingsDoc?.pair ?? "Gold OTC";
  const cfg = getPairConfig(pairId);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const handleSelect = (pair: string) => {
    t.changePair(pair);
    setOpen(false);
  };

  return (
    <div className="relative" ref={ref}>
      {/* Trigger button — displays current pair with color dot */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-card/80 px-2.5 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-foreground transition-colors hover:border-border hover:bg-accent"
        title="Select OTC trade pair"
      >
        <span
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: cfg.color }}
        />
        <span className="max-w-[100px] truncate">{cfg.label}</span>
        <ChevronDown
          className={`size-3 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {/* Dropdown list */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className="absolute right-0 top-full z-50 mt-1 w-56 overflow-hidden rounded-xl border border-border/60 bg-card shadow-xl"
          >
            <div className="max-h-[320px] overflow-y-auto p-1">
              {OTC_PAIRS.map((pid) => {
                const pc = getPairConfig(pid);
                const active = pid === pairId;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => handleSelect(pid)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] font-semibold transition-colors ${
                      active
                        ? "bg-amber-400/10 text-amber-300"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: pc.color }}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="truncate">{pc.label}</p>
                      <p className="text-[9px] text-muted-foreground/60 capitalize">
                        {pc.volatility.replace("-", " ")} volatility
                      </p>
                    </div>
                    {active && <Check className="size-3 shrink-0 text-amber-400" />}
                  </button>
                );
              })}
            </div>
            {/* Pair info footer */}
            <div className="border-t border-border/40 px-2.5 py-1.5">
              <p className="text-[9px] text-muted-foreground/50">
                Payout: {cfg.payoutsByTimeframe[0]}–{cfg.payoutsByTimeframe[5]}%
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
