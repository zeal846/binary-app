import { Kbd } from "@/components/ui/kbd";
import { BROKERS } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { STALE_SYNC_MS } from "@/hooks/use-stale-balance-alert";
import {
  bridgeStatusSummary,
  bridgeSyncState,
  type BridgeSyncState,
} from "@/lib/trade-route";
import { formatCountdown, formatTimeAgo, formatUsd } from "@/lib/trading-utils";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ExternalLink,
  Link2,
  Timer,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Balance-bridge status bar — the prominent, always-visible sync readout.
//
// Binary brokers expose no balance API, so the ledger only corresponds with
// the real broker account while the bridge is kept synced. This bar makes the
// freshness of that correspondence impossible to miss: the ACTIVE account's
// state (never matched / synced / near-stale / stale) with a live countdown
// to the stale edge, the whole-bridge health across every ledger, and
// one-click actions (Sync now via S, open the broker cabinet) right there.
// ---------------------------------------------------------------------------

/** Human label for the source that last matched the ledger to the broker. */
const SYNC_SOURCE_LABEL: Record<string, string> = {
  web: "terminal",
  mobile: "mobile app",
  api: "API",
  manual: "manual match",
};

const STATE_META: Record<
  BridgeSyncState,
  {
    label: string;
    chip: string;
    dot: string;
    icon: "check" | "warn" | "timer";
    hint: string;
  }
> = {
  synced: {
    label: "SYNCED",
    chip: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
    dot: "bg-emerald-400",
    icon: "check",
    hint: "Ledger matched to the broker balance — auto-track keeps it in lock-step from here.",
  },
  "near-stale": {
    label: "NEAR-STALE",
    chip: "border-amber-400/30 bg-amber-400/10 text-amber-300",
    dot: "bg-amber-400",
    icon: "timer",
    hint: "Sync is expiring soon — press S to refresh the match with your broker balance.",
  },
  stale: {
    label: "STALE",
    chip: "border-rose-400/40 bg-rose-400/10 text-rose-300",
    dot: "bg-rose-400",
    icon: "warn",
    hint: "Sync has expired — press S to re-anchor to the real broker balance.",
  },
  never: {
    label: "NEVER MATCHED",
    chip: "border-amber-400/30 bg-amber-400/10 text-amber-300",
    dot: "bg-amber-400",
    icon: "warn",
    hint: "Ledger starts at the default amount — press S (or the ✏️ on a balance card) with your real broker balance.",
  },
};

export function BalanceBridgeStatusBar({ t }: { t: TradingTerminal }) {
  const active =
    t.accounts.find(
      (a) => a.broker === t.broker && a.accountType === t.accountType,
    ) ?? null;
  const state = bridgeSyncState(active, t.now, STALE_SYNC_MS);
  const meta = STATE_META[state];
  const summary = bridgeStatusSummary(t.accounts, t.now, STALE_SYNC_MS);
  const brokerMeta = BROKERS.find((b) => b.id === t.broker) ?? BROKERS[0];

  // Live countdown to the stale edge for the ACTIVE ledger.
  const msToStale =
    active?.syncedAt != null
      ? Math.max(0, active.syncedAt + STALE_SYNC_MS - t.now)
      : 0;
  const sourceLabel = active?.syncedFrom
    ? (SYNC_SOURCE_LABEL[active.syncedFrom] ?? active.syncedFrom)
    : "ledger";

  // Same behavior as the global "S" shortcut — opens the balance-sync editor
  // for the active account, pre-filled with the last known balance.
  const syncNow = () => {
    document
      .querySelector<HTMLElement>(`[data-balance-sync="${t.accountType}"]`)
      ?.click();
  };
  const openCabinet = () =>
    window.open(brokerMeta.portalUrl, "_blank", "noopener,noreferrer");

  const icon =
    meta.icon === "check" ? (
      <CheckCircle2 className="size-3.5" />
    ) : meta.icon === "timer" ? (
      <Timer className="size-3.5" />
    ) : (
      <AlertTriangle className="size-3.5" />
    );

  return (
    <section
      data-testid="balance-bridge-status-bar"
      className={`mt-3 rounded-xl border p-3 transition-colors ${
        state === "stale"
          ? "border-rose-400/40 bg-rose-400/[0.06]"
          : state === "never" || state === "near-stale"
            ? "border-amber-400/30 bg-amber-400/[0.05]"
            : "border-emerald-400/30 bg-emerald-400/[0.04]"
      }`}
    >
      {/* Header row — name + whole-bridge health chips */}
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
          <Link2 className="size-3.5 text-amber-400" />
          Balance Bridge · sync status
        </p>
        <span
          className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${meta.chip}`}
        >
          <span className={`size-1.5 rounded-full ${meta.dot}`} />
          {icon}
          {meta.label}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1.5 text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground">
          {summary.total > 0 && (
            <span
              title="Ledgers matched and fresh"
              className="rounded-full border border-emerald-400/20 bg-emerald-400/5 px-1.5 py-0.5 text-emerald-300"
            >
              {summary.synced} synced
            </span>
          )}
          {summary.nearStale > 0 && (
            <span
              title="Ledgers approaching the no-match mark"
              className="rounded-full border border-amber-400/20 bg-amber-400/5 px-1.5 py-0.5 text-amber-300"
            >
              {summary.nearStale} near-stale
            </span>
          )}
          {summary.stale > 0 && (
            <span
              title="Ledgers past the no-match mark — re-anchor with S"
              className="rounded-full border border-rose-400/30 bg-rose-400/10 px-1.5 py-0.5 text-rose-300"
            >
              {summary.stale} stale
            </span>
          )}
          {summary.never > 0 && (
            <span
              title="Ledgers never matched to a broker balance"
              className="rounded-full border border-amber-400/20 bg-amber-400/5 px-1.5 py-0.5 text-amber-300"
            >
              {summary.never} unmatched
            </span>
          )}
        </span>
      </div>

      {/* Active account row — balance + matched-via + live countdown */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border/60 bg-card/60 px-2.5 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider">
          <span className="relative flex size-2 shrink-0">
            <span
              className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${meta.dot}`}
            />
            <span
              className={`relative inline-flex size-2 rounded-full ${meta.dot}`}
            />
          </span>
          {brokerMeta.label} {t.accountType}
        </span>
        <span className="font-mono text-xs font-extrabold tabular-nums">
          {active?.balance != null ? formatUsd(active.balance) : "—"}
        </span>
        {active?.syncedAt != null ? (
          <>
            <span className="text-[9px] text-muted-foreground">
              matched via {sourceLabel} ·{" "}
              {formatTimeAgo(active.syncedAt, t.now)}
            </span>
            <span
              data-testid="bridge-stale-countdown"
              className={`font-mono text-[10px] font-bold tabular-nums ${
                state === "stale"
                  ? "text-rose-300"
                  : state === "near-stale"
                    ? "text-amber-300"
                    : "text-emerald-300"
              }`}
            >
              {state === "stale"
                ? "stale — re-anchor now"
                : msToStale > 86400000
                  ? "permanent — always fresh"
                  : `stale in ${formatCountdown(msToStale)}`}
            </span>
          </>
        ) : (
          <span className="text-[9px] font-semibold text-amber-300/80">
            never matched to {brokerMeta.label} yet — set your real balance
          </span>
        )}
      </div>

      {/* Actions + honesty note */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[9px] leading-3.5 text-muted-foreground/70">
          {meta.hint} The terminal settles its own ledger instantly; the{" "}
          {brokerMeta.label} balance only moves when you confirm the same
          ticket in its cabinet.
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="bridge-sync-now"
            onClick={syncNow}
            title="Open the balance-sync editor for the active account (same as pressing S)"
            className="flex items-center gap-1.5 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-amber-300 transition-colors hover:bg-amber-400/20 active:scale-[0.98]"
          >
            <ArrowLeftRight className="size-3" />
            Sync now
            <Kbd className="h-4 min-w-4 px-1 text-[8px]">S</Kbd>
          </button>
          <button
            type="button"
            onClick={openCabinet}
            title={`Open the ${brokerMeta.label} cabinet to read/confirm your real balance`}
            className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-[9px] font-extrabold uppercase tracking-widest text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Open {brokerMeta.label} cabinet
            <ExternalLink className="size-3" />
          </button>
        </div>
      </div>
    </section>
  );
}
