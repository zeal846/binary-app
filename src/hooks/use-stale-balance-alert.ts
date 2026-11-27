import { useEffect, useRef } from "react";
import { toast as sonnerToast } from "sonner";

import { staleDigestMessage, summarizeStaleLedgers } from "@/lib/trade-route";

/**
 * A ledger not re-matched to the real broker balance for this long is stale.
 * Matches AccountStrip / BrokerBalanceCards so all three stay in sync.
 */
export const STALE_SYNC_MS = 365 * 24 * 60 * 60 * 1000; // 365 days — permanent once synced

type StaleAccount = {
  _id: string | { toString(): string };
  accountType: string;
  broker: string;
  brokerLabel?: string;
  syncedAt?: number | null;
};

type ToastFn = (message: string) => void;

/**
 * Stale-balance DIGEST — one toast per change event, not one per ledger.
 *
 * Whenever a demo/live ledger newly crosses the ten-minute no-match mark,
 * ONE toast fires listing EVERY currently-stale ledger ("2 stale balances:
 * POCKET OPTION demo, QUOTEX live — press S to re-anchor…"). The first
 * evaluation is primed (never alerts on page load for ledgers that were
 * already stale); re-syncing a ledger re-arms it so the next crossing joins
 * the next digest. The toast fn is injectable for tests — no module mocks.
 */
export function useStaleBalanceAlert(
  accounts: StaleAccount[],
  now: number,
  enabled = true,
  toastFn: ToastFn = (msg) => sonnerToast.warning(msg),
) {
  const current = useRef<Set<string>>(new Set());
  const primed = useRef(false);

  useEffect(() => {
    const { keys } = summarizeStaleLedgers(accounts, now, STALE_SYNC_MS);
    const staleSet = new Set(keys);

    if (!primed.current) {
      primed.current = true;
      current.current = staleSet;
      return;
    }

    // A ledger newly crossed the stale mark (or the set otherwise changed).
    const joined = [...staleSet].some((k) => !current.current.has(k));
    current.current = staleSet;

    if (joined && staleSet.size > 0 && enabled) {
      const { ledgers } = summarizeStaleLedgers(accounts, now, STALE_SYNC_MS);
      toastFn(staleDigestMessage(ledgers));
    }
  }, [accounts, now, enabled, toastFn]);
}
