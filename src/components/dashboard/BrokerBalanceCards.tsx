import { api } from "@/convex/_generated/api";
import { resolveReminderDelay } from "@/convex/lib/constants";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { formatUsd } from "@/lib/trading-utils";
import { useQuery } from "convex/react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Cable,
  Check,
  ExternalLink,
  Landmark,
  Pencil,
  Wallet,
} from "lucide-react";
import { useState } from "react";

// ---------------------------------------------------------------------------
// Per-broker balance sync cards
//
// The main account strip shows demo/live balances for the broker the terminal
// is actively trading. These cards cover EVERY OTHER connected broker — one
// card per broker with both balances, an inline sync editor per account, and
// a one-click "match from cabinet" that opens that broker's cabinet and
// pre-fills the editor. Balances are the same reactive Convex ledger the
// strip uses, so a match (or a bridge push) re-renders here instantly.
// ---------------------------------------------------------------------------

type AccountLike = TradingTerminal["accounts"][number];

/** A ledger not re-matched to the real broker balance for this long is stale. */
const STALE_SYNC_MS = 365 * 24 * 60 * 60 * 1000; // 365 days — permanent once synced

const SYNC_SOURCE_LABEL: Record<string, string> = {
  web: "terminal",
  mobile: "mobile app",
  api: "API",
  manual: "manual match",
};

function timeAgo(ts: number): string {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** One demo/live ledger row — balance + inline sync editor + cabinet match. */
function SyncRow({
  label,
  tone,
  acc,
  brokerLabel,
  portalUrl,
  onSave,
  now,
}: {
  label: string;
  tone: "up" | "down";
  acc: AccountLike | undefined;
  brokerLabel: string;
  portalUrl: string;
  onSave: (value: number) => void;
  now: number;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const startSync = () => {
    setDraft(acc != null ? String(acc.balance) : "");
    setEditing(true);
  };
  const connected = acc != null;
  const syncedAt = acc?.syncedAt ?? null;
  const syncedFrom = acc?.syncedFrom ?? null;
  const stale =
    syncedAt != null && acc != null && now - syncedAt > STALE_SYNC_MS;

  return (
    <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
      <div className="min-w-0">
        <p
          className={`text-[9px] font-extrabold uppercase tracking-widest ${
            tone === "up" ? "text-emerald-400" : "text-rose-400"
          }`}
        >
          {label}
        </p>
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const n = Math.round(Number(draft) * 100) / 100;
              if (Number.isFinite(n) && n >= 0.01) onSave(n);
              setEditing(false);
            }}
            className="mt-1 flex items-center gap-1.5"
          >
            <input
              autoFocus
              type="number"
              step="0.01"
              min="0"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Broker balance"
              aria-label={`${label} balance`}
              className="w-full min-w-0 rounded-md border border-border bg-card px-2 py-1 text-xs tabular-nums outline-none focus:border-ring"
            />
            <button
              type="submit"
              title="Save balance"
              className="shrink-0 rounded-md border border-emerald-400/30 bg-emerald-400/10 p-1 text-emerald-300 transition-colors hover:bg-emerald-400/20"
            >
              <Check className="size-3" />
            </button>
          </form>
        ) : (
          <p className="mt-0.5 truncate text-base font-extrabold tabular-nums">
            {acc?.balance != null ? formatUsd(acc.balance) : "—"}
          </p>
        )}
        {!editing &&
          (syncedAt != null ? (
            <p
              title={`Ledger matched to the ${brokerLabel} balance via ${
                syncedFrom ? (SYNC_SOURCE_LABEL[syncedFrom] ?? syncedFrom) : "ledger"
              }`}
              className="mt-0.5 flex items-center gap-1 text-[9px] font-semibold text-emerald-300/80"
            >
              <Check className="size-2.5 shrink-0" />
              <span className="truncate">
                matched · {timeAgo(syncedAt)}
              </span>
              {stale && (
                <span className="flex shrink-0 animate-pulse items-center gap-1 font-extrabold uppercase tracking-wider text-amber-300">
                  <AlertTriangle className="size-2.5" /> stale
                </span>
              )}
            </p>
          ) : (
            <p className="mt-0.5 truncate text-[9px] font-semibold text-amber-300/70">
              not matched to {brokerLabel} yet
            </p>
          ))}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {!editing && (
          <>
            <button
              type="button"
              title={`Match ${brokerLabel} ${label.toLowerCase()} balance`}
              onClick={startSync}
              disabled={!connected}
              className="rounded-md border border-border p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Pencil className="size-3" />
            </button>
            <button
              type="button"
              title={
                connected
                  ? `Open the ${brokerLabel} cabinet and match your balance`
                  : `Select ${brokerLabel} in the terminal to start tracking its balances`
              }
              onClick={() => {
                window.open(portalUrl, "_blank", "noopener,noreferrer");
                if (connected) startSync();
              }}
              disabled={!connected}
              className={`flex items-center gap-1 rounded-md border px-1.5 py-1 text-[8px] font-extrabold uppercase tracking-widest transition-colors ${
                connected
                  ? "border-amber-400/20 bg-amber-400/5 text-amber-300 hover:bg-amber-400/10"
                  : "cursor-not-allowed border-border/60 bg-card/40 text-muted-foreground/40"
              }`}
            >
              <ArrowLeftRight className="size-3" />
              Cabinet
              <ExternalLink className="size-2.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Settled P&L for a broker — net of every closed trade on its ledgers. */
function brokerPnl(t: TradingTerminal, brokerId: string) {
  const settled = t.trades.filter(
    (tr) =>
      tr.broker === brokerId && tr.status !== "open" && tr.status !== "void",
  );
  return {
    net: settled.reduce((sum, tr) => sum + (tr.result ?? 0), 0),
    count: settled.length,
  };
}

export function BrokerBalanceCards({ t }: { t: TradingTerminal }) {
  const connections = useQuery(api.brokers.catalog) ?? [];
  // Routed-ticket ledger — drives each broker's awaiting-confirmation count.
  const routes = useQuery(api.trading.tradeRoutes.list, {}) ?? [];
  const connected = connections.filter((c) => c.status === "connected");
  // The strip already shows the actively-selected broker — cover the rest.
  const others = connected.filter((c) => c.id !== t.broker);
  if (others.length === 0) return null;
  const now = t.now;

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      data-testid="broker-balance-cards"
      className="mt-3 rounded-xl border border-border/70 bg-card/70 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider">
          <Wallet className="size-3.5 text-amber-400" />
          Per-broker balances
          <span className="text-[9px] font-bold normal-case tracking-normal text-muted-foreground">
            demo + live · synced from each broker cabinet
          </span>
        </p>
        <p className="text-[9px] text-muted-foreground/70">
          {others.length} other connected broker{others.length === 1 ? "" : "s"}
        </p>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {others.map((b) => {
          const demo = t.accounts.find(
            (a) => a.broker === b.id && a.accountType === "demo",
          );
          const live = t.accounts.find(
            (a) => a.broker === b.id && a.accountType === "live",
          );
          const hasAccounts = demo != null || live != null;
          const pnl = brokerPnl(t, b.id);
          // This broker's unconfirmed-reminder state: the configured delay
          // (override map, else global default) + tickets still awaiting
          // cabinet confirmation — the reminder countdown context.
          const reminderDelay = resolveReminderDelay(
            b.id,
            t.reminderDelayMinutes,
            t.reminderDelayByBroker,
          );
          const awaiting = routes.filter(
            (r) => r.broker === b.id && r.confirmedAt == null,
          ).length;
          return (
            <div
              key={b.id}
              className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card/60 p-3"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <p className="flex min-w-0 items-center gap-2">
                  <span className="relative flex size-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                    <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
                  </span>
                  <Landmark className="size-3.5 shrink-0 text-amber-400" />
                  <span className="truncate text-xs font-extrabold tracking-wide">
                    {b.label}
                  </span>
                </p>
                <span className="shrink-0 truncate text-[9px] text-muted-foreground">
                  {b.domain}
                </span>
              </div>

              {hasAccounts ? (
                <>
                  <SyncRow
                    label="Demo"
                    tone="up"
                    acc={demo}
                    brokerLabel={b.label}
                    portalUrl={b.portalUrl}
                    now={now}
                    onSave={(v) => demo && t.setAccountBalance(demo._id, v)}
                  />
                  <SyncRow
                    label="Live"
                    tone="down"
                    acc={live}
                    brokerLabel={b.label}
                    portalUrl={b.portalUrl}
                    now={now}
                    onSave={(v) => live && t.setAccountBalance(live._id, v)}
                  />
                  {/* Settled P&L history on this broker's ledgers */}
                  <div className="mt-0.5 flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card/50 px-2 py-1.5">
                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                      P&L · {pnl.count} settled
                    </span>
                    <span
                      className={`truncate font-mono text-[11px] font-extrabold tabular-nums ${
                        pnl.net > 0
                          ? "text-emerald-300"
                          : pnl.net < 0
                            ? "text-rose-300"
                            : "text-muted-foreground"
                      }`}
                      title={`${pnl.count} settled ${pnl.count === 1 ? "trade" : "trades"} on ${b.label}`}
                    >
                      {formatUsd(pnl.net, { sign: true })}
                    </span>
                  </div>
                  {/* Unconfirmed-reminder state — this broker's configured nudge
                      delay + how many tickets are still awaiting confirmation */}
                  <div
                    data-testid="broker-reminder-chip"
                    title={`Unconfirmed tickets on ${b.label} are emailed to you after ${reminderDelay} min without a cabinet confirmation — set it in Trade-through.`}
                    className="mt-0.5 flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card/50 px-2 py-1.5"
                  >
                    <span className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                      <Bell className="size-2.5 text-amber-400" />
                      reminder
                    </span>
                    <span
                      className={`truncate font-mono text-[10px] font-extrabold tabular-nums ${
                        awaiting > 0 ? "text-amber-300" : "text-muted-foreground"
                      }`}
                    >
                      {reminderDelay}m
                      {awaiting > 0 ? ` · ${awaiting} awaiting` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => t.selectBroker(b.id)}
                    title={`Trade with ${b.label} — switches the terminal to this broker`}
                    className="mt-0.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-[8px] font-extrabold uppercase tracking-widest text-muted-foreground transition-colors hover:border-amber-400/30 hover:bg-amber-400/10 hover:text-amber-300"
                  >
                    <Cable className="size-3" />
                    Use in terminal
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => t.selectBroker(b.id)}
                  title={`Switch the terminal to ${b.label} — its demo/live ledgers start tracking here`}
                  className="flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-400/20 bg-emerald-400/5 px-2 py-2 text-[9px] font-extrabold uppercase tracking-widest text-emerald-300 transition-colors hover:bg-emerald-400/10"
                >
                  <ArrowLeftRight className="size-3" />
                  Select {b.label} to start tracking
                </button>
              )}
            </div>
          );
        })}
      </div>
    </motion.section>
  );
}
