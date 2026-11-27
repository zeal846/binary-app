import { useEffect, useRef } from "react";
import { toast as sonnerToast } from "sonner";

import { formatUsd } from "@/lib/trading-utils";

/**
 * Settle-triggered re-anchor reminders.
 *
 * The terminal settles the LEDGER the moment a trade closes, but the broker
 * balance only changes when the operator confirms the same ticket inside the
 * cabinet — so the ledger number and the real broker number drift apart the
 * instant a trade settles. This hook fires ONE reminder per newly-settled
 * trade (primed on mount — pre-existing history never alerts) with a
 * one-click "Re-anchor (S)" action that opens the balance-sync editor for the
 * settled account's type. It only reminds when the account was actually
 * matched to a real broker balance (syncedAt set) — there is no anchor to
 * re-set otherwise. The toast fn is injectable for tests — no module mocks.
 */

/** A settled trade as this hook needs it (subset of the Convex doc). */
export interface SettledTradeLike {
  _id: string | { toString(): string };
  accountId: string | { toString(): string };
  accountType: string;
  broker: string;
  brokerLabel?: string;
  direction: "BUY" | "SELL";
  pair: string;
  amount: number;
  result: number;
  status: string;
  closedAt?: number | null;
}

/** One-line reminder body — the settled P&L + which broker ledger to re-anchor. */
export function settleReanchorMessage(trade: SettledTradeLike): string {
  const label = (trade.brokerLabel ?? trade.broker).toUpperCase();
  return `Ledger settled · ${formatUsd(trade.result, { sign: true })} ${trade.direction} ${trade.pair} on ${label} ${trade.accountType} — re-anchor (S) so the terminal matches your real broker balance.`;
}

type ToastFn = (
  message: string,
  action?: { label: string; onClick: () => void },
) => void;

export function useSettleReanchorReminder(
  trades: SettledTradeLike[],
  accounts: Array<{
    _id: string | { toString(): string };
    syncedAt?: number | null;
  }>,
  enabled = true,
  toastFn: ToastFn = (msg, action) =>
    sonnerToast(msg, action ? { action } : undefined),
) {
  const seen = useRef<Set<string>>(new Set());
  const primed = useRef(false);

  useEffect(() => {
    const settled = trades.filter(
      (tr) => tr.status !== "open" && tr.status !== "void",
    );
    const ids = new Set(settled.map((tr) => String(tr._id)));

    // Prime on mount — trades that already settled are never re-reminded.
    if (!primed.current) {
      primed.current = true;
      seen.current = ids;
      return;
    }

    for (const tr of settled) {
      const id = String(tr._id);
      if (seen.current.has(id)) continue;
      // Record FIRST — a muted reminder is consumed silently, never replayed
      // later when alerts come back on (same rule as the stale digest).
      seen.current.add(id);
      if (!enabled) continue;
      // Only meaningful when the ledger was matched to a real broker balance
      // — there is no anchor to re-set on an un-matched account.
      const acc = accounts.find(
        (a) => String(a._id) === String(tr.accountId),
      );
      if (!acc || typeof acc.syncedAt !== "number") continue;
      toastFn(settleReanchorMessage(tr), {
        label: "Re-anchor (S)",
        onClick: () => {
          document
            .querySelector<HTMLElement>(
              `[data-balance-sync="${tr.accountType}"]`,
            )
            ?.click();
        },
      });
    }
  }, [trades, accounts, enabled, toastFn]);
}
