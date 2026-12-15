/* eslint-disable react-refresh/only-export-components */
import { getActiveSessionIds } from "@/lib/market-sessions";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import type { AccountType, FeedMode } from "@/hooks/terminal-types";
import type { Vote } from "@/lib/signal-engine";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";

// ---------------------------------------------------------------------------
// Market feed truth badge — resolved from the REAL terminal state so every
// surface (chart + account strip, operator and subscriber) shows the same
// honest label. The label is driven by the account MODE + the sync match:
//   · SIMULATED FEED → demo mode whose real demo balance has NOT been
//                      synchronously matched to a connected broker yet:
//                      local demo only. NEVER shown outside demo mode.
//   · DEMO FEED      → demo mode whose terminal demo balance HAS been
//                      matched to the real-time demo balance of a
//                      synchronously connected broker — real, not local.
//   · LIVE FEED      → live mode with the real gold feed engaged. It shows
//                      the moment the live account is active (the feed is
//                      real); an unmatched live balance keeps the amber
//                      tone and the sync warning, but the label stays LIVE.
//   · LIVE FEED · UNSYNCED → live mode with the real feed NOT engaged (a
//                      manual offline override): the feed never fakes LIVE.
// The badge auto-flips the moment the sync lands, with no reload — nothing
// is mocked or fabricated on either side.
// ---------------------------------------------------------------------------

export type FeedStateKey =
  | "live"
  | "liveUnsynced"
  | "liveUnmatched"
  | "demo"
  | "simulated";

export interface FeedStateInfo {
  key: FeedStateKey;
  label: string;
  tone: string;
  hint: string;
}

/** Minimal structural view of the terminal the resolver needs (testable). */
export interface FeedStateInput {
  feedMode: FeedMode;
  accountType: AccountType;
  selectedAccount: { syncedAt?: number | null } | null;
}

export function resolveFeedState(t: FeedStateInput): FeedStateInfo {
  const matched = t.selectedAccount?.syncedAt != null;
  if (t.accountType === "demo") {
    return matched
      ? {
          key: "demo" as const,
          label: "DEMO FEED",
          tone: "border-sky-400/30 bg-sky-400/10 text-sky-300",
          hint: "Real demo — terminal demo balance matched to the connected broker's real-time demo balance; settlements hit the real ledger.",
        }
      : {
          key: "simulated" as const,
          label: "SIMULATED FEED",
          tone: "border-amber-400/30 bg-amber-400/10 text-amber-300",
          hint: "Demo mode only — local demo before the real demo balance is matched. Sync the demo balance to the connected broker (S) to switch to the real DEMO feed.",
        };
  }
  // Live mode — the real gold feed is engaged automatically, so the badge
  // reads LIVE FEED the moment the live account is active. The balance match
  // is a separate gate: an unmatched live balance keeps the amber tone and
  // the sync warning, but the feed itself is still the real one.
  if (t.feedMode === "live") {
    return matched
      ? {
          key: "live" as const,
          label: "LIVE FEED",
          tone: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
          hint: "Real live — live account balance matched to the connected broker's real-time balance; executions mirror on the broker layer.",
        }
      : {
          key: "liveUnsynced" as const,
          label: "LIVE FEED",
          tone: "border-amber-400/40 bg-amber-400/10 text-amber-300",
          hint: "Live feed — real gold prices are streaming on the live account. Match the live balance (S) before any trade executes on the broker layer.",
        };
  }
  return {
    key: "liveUnmatched" as const,
    label: "LIVE FEED · UNSYNCED",
    tone: "border-amber-400/40 bg-amber-400/10 text-amber-300",
    hint: "Live mode — the real feed is not engaged. Switch the feed to LIVE and match the live balance (S) before any trade executes on the broker layer.",
  };
}

/** Direction chip — green BUY / red SELL / amber HOLD. */
export function VoteChip({ vote }: { vote: Vote }) {
  if (vote === "BUY") {
    return (
      <span className="flex items-center gap-0.5 text-[11px] font-bold text-emerald-400">
        <ArrowUpRight className="size-3.5" /> BUY
      </span>
    );
  }
  if (vote === "SELL") {
    return (
      <span className="flex items-center gap-0.5 text-[11px] font-bold text-rose-400">
        <ArrowDownRight className="size-3.5" /> SELL
      </span>
    );
  }
  return (
    <span className="flex items-center gap-0.5 text-[11px] font-bold text-amber-400">
      <Minus className="size-3.5" /> HOLD
    </span>
  );
}

/** Live machine-status chip metadata (label, dot, ring, optional pulse). */
export function statusChip(t: TradingTerminal) {
  const o = t.openTrade;
  if (o) {
    return {
      label: "TRADE OPEN",
      dot: "bg-sky-400",
      ring: "border-sky-400/30 bg-sky-400/10 text-sky-300",
    };
  }
  if (t.newsHaltId) {
    return {
      label: "NEWS HOLD",
      dot: "bg-rose-400",
      ring: "border-rose-400/30 bg-rose-400/10 text-rose-300",
      pulse: true,
    };
  }
  if (
    t.sessionsEnabled &&
    t.enabledSessions.length > 0 &&
    !getActiveSessionIds(t.now).some((id) => t.enabledSessions.includes(id))
  ) {
    return {
      label: "OUTSIDE WINDOW",
      dot: "bg-sky-400",
      ring: "border-sky-400/30 bg-sky-400/10 text-sky-300",
    };
  }
  if (t.payoutPct < t.minPayout) {
    return {
      label: "PAYOUT GUARD",
      dot: "bg-amber-400",
      ring: "border-amber-400/30 bg-amber-400/10 text-amber-300",
      pulse: true,
    };
  }
  if (t.mode === "auto" && t.ordersToday >= t.dailyOrderLimit && !t.openTrade) {
    return {
      label: "DAILY LIMIT",
      dot: "bg-rose-400",
      ring: "border-rose-400/30 bg-rose-400/10 text-rose-300",
      pulse: true,
    };
  }
  if (t.mode === "auto") {
    if (!t.running) {
      return {
        label: "BOT PAUSED",
        dot: "bg-zinc-400",
        ring: "border-zinc-400/30 bg-zinc-400/10 text-zinc-300",
      };
    }
    if (t.signal && t.signal.direction !== "HOLD" && t.signal.consensus >= t.threshold) {
      return {
        label: "SIGNAL READY",
        dot: "bg-emerald-400",
        ring: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
      };
    }
    return {
      label: "SCANNING · STANDBY",
      dot: "bg-amber-400",
      ring: "border-amber-400/30 bg-amber-400/10 text-amber-300",
      pulse: true,
    };
  }
  return {
    label: "MANUAL MODE",
    dot: "bg-indigo-400",
    ring: "border-indigo-400/30 bg-indigo-400/10 text-indigo-300",
  };
}

/** Semicircular consensus gauge with a threshold gate marker. */
export function ConsensusGauge({ value, threshold }: { value: number; threshold: number }) {
  const r = 62;
  const cx = 80;
  const cy = 86;
  const circ = Math.PI * r;
  const pct = Math.max(0, Math.min(100, value));
  const reached = pct >= threshold;
  const color = reached ? "var(--up, #10b981)" : "var(--gold, #f5c451)";

  const th = Math.PI * (1 - threshold / 100);
  const thX = cx + r * Math.cos(th);
  const thY = cy - r * Math.sin(th);

  return (
    <div className="relative">
      <svg
        viewBox="0 0 160 112"
        className="mx-auto w-full max-w-[320px] overflow-visible"
      >
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          stroke="currentColor"
          strokeOpacity={0.08}
          strokeWidth={11}
          fill="none"
          strokeLinecap="round"
        />
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          stroke={color}
          strokeWidth={11}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${(pct / 100) * circ} ${circ}`}
          style={{ transition: "stroke-dasharray 0.8s ease" }}
        />
        {/* threshold marker */}
        <line
          x1={thX - 5}
          y1={thY - 5}
          x2={thX + 5}
          y2={thY + 5}
          stroke="currentColor"
          strokeOpacity={0.55}
        />
        <circle cx={thX} cy={thY} r={2.5} fill="currentColor" />
        <text
          x={thX}
          y={thY - 11}
          textAnchor="middle"
          fontSize={9}
          fontWeight={600}
          fill="currentColor"
          fillOpacity={0.55}
        >
          {threshold}% GATE
        </text>
        <text
          x={cx}
          y={cy - 2}
          textAnchor="middle"
          fontSize={27}
          fontWeight={800}
          fill="currentColor"
        >
          {pct}%
        </text>
        <text
          x={cx}
          y={cy + 15}
          textAnchor="middle"
          fontSize={9}
          letterSpacing={1.5}
          fill="currentColor"
          fillOpacity={0.5}
        >
          CONSENSUS
        </text>
      </svg>
    </div>
  );
}
