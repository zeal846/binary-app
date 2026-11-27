import type {
  BrokerLinkResult,
  BrokerLinkState,
  BrokerValidationRow,
} from "@/hooks/use-broker-funding";
import { AlertTriangle, Check, ShieldCheck } from "lucide-react";

const KIND_LABEL: Record<BrokerLinkResult["kind"], string> = {
  portal: "Cabinet",
  deposit: "Deposit",
  withdraw: "Withdraw",
};

const STATE_LABEL: Record<BrokerLinkState, string> = {
  ok: "OK",
  blocked: "Gated",
  broken: "Fallback",
  error: "Fallback",
  unreachable: "Fallback",
};

const STATE_CLS: Record<BrokerLinkState, string> = {
  ok: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  blocked: "border-sky-400/30 bg-sky-400/10 text-sky-300",
  broken: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  error: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  unreachable: "border-zinc-500/40 bg-card text-muted-foreground",
};

/**
 * Compact per-broker funding-link detail: one chip per link (Cabinet,
 * Deposit, Withdraw) showing whether the reachability sweep marked it OK,
 * login-gated, or auto-fell-back to the cabinet root.
 */
export function BrokerLinkChips({
  row,
}: {
  row?: BrokerValidationRow | null;
}) {
  if (!row) {
    return (
      <span className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-wider text-muted-foreground/60">
        links not checked
      </span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {row.links.map((l) => (
        <span
          key={l.kind}
          title={`${KIND_LABEL[l.kind]}: ${l.url}${
            l.status ? ` · HTTP ${l.status}` : ""
          }`}
          className={`flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-wider ${STATE_CLS[l.state]}`}
        >
          {l.state === "ok" ? (
            <Check className="size-2.5" />
          ) : l.state === "blocked" ? (
            <ShieldCheck className="size-2.5" />
          ) : (
            <AlertTriangle className="size-2.5" />
          )}
          {KIND_LABEL[l.kind]} · {STATE_LABEL[l.state]}
        </span>
      ))}
    </div>
  );
}
