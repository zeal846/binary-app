import { api } from "@/convex/_generated/api";
import { BROKERS } from "@/convex/lib/constants";
import type { BrokerId } from "@/convex/lib/constants";
import { useAction } from "convex/react";
import { useCallback, useEffect, useState } from "react";

export type BrokerLinkState = "ok" | "blocked" | "broken" | "error" | "unreachable";

export interface BrokerLinkResult {
  kind: "portal" | "deposit" | "withdraw";
  url: string;
  status: number | null;
  state: BrokerLinkState;
}

export interface BrokerValidationRow {
  id: BrokerId;
  label: string;
  portal: string;
  deposit: string; // effective URL after auto-fix
  withdraw: string; // effective URL after auto-fix
  links: BrokerLinkResult[];
  ranAt: number;
}

export type ValidationStatus = "idle" | "validating" | "done" | "error";

// Session-scoped cache so the reachability sweep only hits the network once
// per page load, no matter how many components subscribe (account strip +
// broker connect dialog both consume this).
let sharedCache: BrokerValidationRow[] | null = null;
let sharedInflight: Promise<BrokerValidationRow[]> | null = null;

/** A link is usable when it resolved or when it's merely login/bot-gated. */
export function isUsableLink(state?: BrokerLinkState): boolean {
  return state === "ok" || state === "blocked";
}

/** Best deposit URL for a broker: validated deep link, else cabinet root. */
export function resolveDepositUrl(
  brokerId: BrokerId,
  validation?: BrokerValidationRow[] | null,
): string {
  const meta = BROKERS.find((b) => b.id === brokerId) ?? BROKERS[0];
  const row = validation?.find((r) => r.id === brokerId);
  const link = row?.links.find((l) => l.kind === "deposit");
  // Deep link by default; only fall back to the cabinet root once the sweep
  // proves the deep link is unusable.
  if (link) return isUsableLink(link.state) ? link.url : meta.portalUrl;
  return meta.depositUrl;
}

/** Best withdraw URL for a broker: validated deep link, else cabinet root. */
export function resolveWithdrawUrl(
  brokerId: BrokerId,
  validation?: BrokerValidationRow[] | null,
): string {
  const meta = BROKERS.find((b) => b.id === brokerId) ?? BROKERS[0];
  const row = validation?.find((r) => r.id === brokerId);
  const link = row?.links.find((l) => l.kind === "withdraw");
  // Deep link by default; only fall back to the cabinet root once the sweep
  // proves the deep link is unusable.
  if (link) return isUsableLink(link.state) ? link.url : meta.portalUrl;
  return meta.withdrawUrl;
}

/**
 * Validates every broker's funding links once per session and exposes
 * auto-fixed deposit/withdraw URLs (deep link when healthy, cabinet root
 * otherwise) so the user always lands on a working funding page.
 */
export function useBrokerFunding() {
  const validate = useAction(api.brokerConnect.validateLinks);
  const [validation, setValidation] = useState<BrokerValidationRow[] | null>(sharedCache);
  const [status, setStatus] = useState<ValidationStatus>(
    sharedCache ? "done" : "idle",
  );
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (sharedCache) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hydrate of the session cache into local state
      setValidation(sharedCache);
      setStatus("done");
      return;
    }
    let cancelled = false;
    const settle = (rows: BrokerValidationRow[]) => {
      if (!cancelled) {
        setValidation(rows);
        setStatus("done");
      }
    };
    const fail = () => {
      if (!cancelled) setStatus("error");
    };
    if (sharedInflight) {
      sharedInflight.then(settle).catch(fail);
      return;
    }
    setStatus("validating");
    const run = (validate() as Promise<BrokerValidationRow[]>)
      .then((rows) => {
        sharedCache = rows;
        sharedInflight = null;
        return rows;
      })
      .catch((e) => {
        sharedInflight = null;
        throw e;
      });
    sharedInflight = run;
    run.then(settle).catch(fail);
    return () => {
      cancelled = true;
    };
  }, [validate, nonce]);

  const refresh = useCallback(() => {
    sharedCache = null;
    sharedInflight = null;
    setValidation(null);
    setStatus("idle");
    setNonce((n) => n + 1);
  }, []);

  const resolveDeposit = useCallback(
    (id: string) => resolveDepositUrl(id as BrokerId, validation),
    [validation],
  );
  const resolveWithdraw = useCallback(
    (id: string) => resolveWithdrawUrl(id as BrokerId, validation),
    [validation],
  );

  return { validation, status, resolveDeposit, resolveWithdraw, refresh };
}
