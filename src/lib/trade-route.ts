/**
 * Pure, framework-free logic for the trade-through leg — extracted from the
 * TradeThroughPanel, the stale-alert hook and the analytics route audit so
 * every derivation is unit-testable in plain Node with zero mocks.
 */

/** The exact order ticket handed to a broker's cabinet. */
export interface RouteTicket {
  broker: string;
  brokerLabel: string;
  pair: string;
  direction: "BUY" | "SELL";
  amount: number;
  payoutPct: number;
  expirySeconds: number;
}

export interface TicketInput {
  broker: string;
  brokerLabel: string;
  pair: string;
  /** Live signal direction, or the open trade's direction (null before one exists). */
  direction: "BUY" | "SELL" | null;
  amount: number;
  payoutPct: number;
  expirySeconds: number;
}

/** Build the routable ticket for the machine's next execution. */
export function buildRouteTicket(input: TicketInput): RouteTicket | null {
  if (input.direction === null) return null; // nothing decided yet — no route
  return {
    broker: input.broker,
    brokerLabel: input.brokerLabel,
    pair: input.pair,
    direction: input.direction,
    amount: input.amount,
    payoutPct: input.payoutPct,
    expirySeconds: input.expirySeconds,
  };
}

export interface StaleLedger {
  accountType: string;
  /** Uppercase broker label used in the digest message. */
  label: string;
}

export interface StaleSummary {
  /** Stable per-ledger keys (`<accountId>:<accountType>`) — dedupes alerts. */
  keys: string[];
  ledgers: StaleLedger[];
}

/**
 * Which ledgers are stale right now (no match for `staleMs`), plus a human
 * message listing every one of them — the digest body instead of N toasts.
 */
export function summarizeStaleLedgers(
  accounts: Array<{
    _id: string | { toString(): string };
    accountType: string;
    broker: string;
    brokerLabel?: string;
    syncedAt?: number | null;
  }>,
  now: number,
  staleMs: number,
): StaleSummary {
  const keys: string[] = [];
  const ledgers: StaleLedger[] = [];
  for (const acc of accounts) {
    const stale = acc.syncedAt != null && now - acc.syncedAt > staleMs;
    if (!stale) continue;
    keys.push(`${String(acc._id)}:${acc.accountType}`);
    ledgers.push({
      accountType: acc.accountType,
      label: (acc.brokerLabel ?? acc.broker).toUpperCase(),
    });
  }
  return { keys, ledgers };
}

/** One digest line per stale ledger + a count header. */
export function staleDigestMessage(ledgers: StaleLedger[]): string {
  if (ledgers.length === 0) return "";
  const list = ledgers
    .map((l) => `${l.label} ${l.accountType}`)
    .join(", ");
  const noun = ledgers.length === 1 ? "balance is" : "balances are";
  return `${ledgers.length} stale ${noun}: ${list} — press S to re-anchor to the real broker values.`;
}

// ---------------------------------------------------------------------------
// Balance-bridge status (the prominent sync-status bar)
// ---------------------------------------------------------------------------

/** Freshness state of one demo/live ledger vs its last broker match. */
export type BridgeSyncState = "synced" | "near-stale" | "stale" | "never";

/**
 * Classify one ledger's bridge freshness against its last broker match:
 *   - never      → never matched to a real broker balance
 *   - synced     → matched within the stale window, well before the edge
 *   - near-stale → matched, but inside the final `nearMs` before the edge
 *   - stale      → crossed the window — re-anchor (S) is due
 * Pure, so the status bar, cards and tests share one truth.
 */
export function bridgeSyncState(
  acc: { syncedAt?: number | null } | null | undefined,
  now: number,
  staleMs: number,
  nearMs = 120_000,
): BridgeSyncState {
  if (!acc || typeof acc.syncedAt !== "number") return "never";
  const age = now - acc.syncedAt;
  if (age > staleMs) return "stale";
  if (age > staleMs - nearMs) return "near-stale";
  return "synced";
}

export interface BridgeStatusSummary {
  total: number;
  synced: number;
  nearStale: number;
  stale: number;
  never: number;
}

/**
 * Whole-bridge health across every demo/live ledger — how many are matched
 * and fresh, nearing the edge, past it, or never matched. Pure.
 */
export function bridgeStatusSummary(
  accounts: Array<{ syncedAt?: number | null }>,
  now: number,
  staleMs: number,
): BridgeStatusSummary {
  const out: BridgeStatusSummary = {
    total: accounts.length,
    synced: 0,
    nearStale: 0,
    stale: 0,
    never: 0,
  };
  for (const acc of accounts) {
    const s = bridgeSyncState(acc, now, staleMs);
    if (s === "synced") out.synced += 1;
    else if (s === "near-stale") out.nearStale += 1;
    else if (s === "stale") out.stale += 1;
    else out.never += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Route audit (analytics)
// ---------------------------------------------------------------------------

/** Raw per-broker aggregates from the backend stats query. */
export interface BrokerRouteCounts {
  broker: string;
  brokerLabel: string;
  routed: number;
  confirmed: number;
}

export interface BrokerAuditRow extends BrokerRouteCounts {
  /** Confirmation rate 0–100. */
  rate: number;
}

export interface RouteAuditStats {
  total: number;
  confirmed: number;
  unconfirmed: number;
  overallRate: number;
  byBroker: BrokerAuditRow[];
}

/**
 * Turn the backend's raw per-broker counts into the audit view: confirmation
 * rate per broker (0–100), totals and the overall rate, brokers sorted by
 * routed volume. Pure — zero mocks in tests.
 */
export function routeAuditStats(counts: BrokerRouteCounts[]): RouteAuditStats {
  let total = 0;
  let confirmed = 0;
  const byBroker = counts.map((c) => {
    total += c.routed;
    confirmed += c.confirmed;
    return {
      ...c,
      rate: c.routed > 0 ? (c.confirmed / c.routed) * 100 : 0,
    };
  });
  byBroker.sort((a, b) => b.routed - a.routed);
  return {
    total,
    confirmed,
    unconfirmed: total - confirmed,
    overallRate: total > 0 ? (confirmed / total) * 100 : 0,
    byBroker,
  };
}

// ---------------------------------------------------------------------------
// Route-audit CSV export + reminder timeline
// ---------------------------------------------------------------------------

/** A routed ticket row from the persisted trade-through ledger. */
export interface RouteLike {
  broker: string;
  brokerLabel: string;
  direction: "BUY" | "SELL";
  pair: string;
  amount: number;
  routedAt: number;
  confirmedAt?: number | null;
  remindedAt?: number | null;
}

/** Escape a cell for RFC-4180 CSV (quote embedded quotes, drop line breaks). */
function csvCell(v: string | number): string {
  const s = String(v).replace(/[\r\n]+/g, " ");
  if (!/[,"\n]/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

/**
 * Build the downloadable route-audit CSV: per-broker confirmation counts
 * first, then a ticket-level section with the reminder status of every recent
 * route. Pure — exact content is unit-tested with zero mocks.
 */
export function routeAuditCsv(
  stats: BrokerRouteCounts[],
  recent: RouteLike[],
  ctx?: {
    now?: number;
    delayMinutes?: number;
    delayByBroker?: Record<string, number>;
    reminders?: Record<string, { at: number; delivered: boolean }>;
  },
): string {
  const audit = routeAuditStats(stats);
  const lines: string[] = [
    "broker,broker_label,routed,confirmed,confirmation_rate_pct",
    ...audit.byBroker.map((b) =>
      [
        csvCell(b.broker),
        csvCell(b.brokerLabel),
        b.routed,
        b.confirmed,
        b.rate.toFixed(1),
      ].join(","),
    ),
    "",
    "routed_at_utc,broker,direction,pair,amount_usd,status,reminder,reminder_minutes_left",
  ];
  const now = ctx?.now ?? Date.now();
  for (const r of recent) {
    const delayMs =
      (ctx?.delayByBroker?.[r.broker] ?? ctx?.delayMinutes ?? 30) * 60_000;
    const status = routeReminderStatus(
      r,
      ctx?.reminders?.[routeKey(r)],
      now,
      delayMs,
    );
    // Numeric minutes-remaining for spreadsheet sorting: waiting → minutes
    // left, due → 0 (remind now), reminded/confirmed → empty.
    const minutesLeft =
      status?.kind === "waiting"
        ? String(status.minutesLeft)
        : status?.kind === "due"
          ? "0"
          : "";
    lines.push(
      [
        csvCell(new Date(r.routedAt).toISOString()),
        csvCell(r.brokerLabel),
        r.direction,
        csvCell(r.pair),
        r.amount.toFixed(2),
        r.confirmedAt != null ? "confirmed" : "unconfirmed",
        csvCell(reminderStatusLabel(status)),
        minutesLeft,
      ].join(","),
    );
  }
  return lines.join("\n");
}

/**
 * The delay that was in effect when a reminder fired — the actual elapsed
 * minutes between the ticket being routed and the reminder email. Drives the
 * operator console's reminder audit (per-broker delay column). Pure.
 */
export function reminderDelayUsedMinutes(
  routedAt: number,
  remindedAt: number,
): number {
  return Math.round((remindedAt - routedAt) / 60_000);
}

/** Stable key for a route row — used to join reminder events to tickets. */
export function routeKey(
  r: { broker: string; routedAt: number },
): string {
  return `${r.broker}:${r.routedAt}`;
}

/** One reminder event for a route — from the backend reminderLog query. */
export interface RouteReminderEvent {
  at: number;
  delivered: boolean;
}

/**
 * The reminder timeline state of one ticket: already reminded (with delivery
 * status when known), due for a reminder right now, or waiting with the
 * minutes left. Confirmed tickets have no reminder interest (null). Pure.
 */
export function routeReminderStatus(
  route: {
    broker: string;
    routedAt: number;
    confirmedAt?: number | null;
    remindedAt?: number | null;
  },
  reminder: RouteReminderEvent | undefined,
  now: number,
  delayMs: number,
):
  | { kind: "reminded"; at: number; delivered?: boolean }
  | { kind: "due" }
  | { kind: "waiting"; minutesLeft: number }
  | null {
  if (route.confirmedAt != null) return null;
  if (route.remindedAt != null || reminder) {
    return {
      kind: "reminded",
      at: reminder?.at ?? route.remindedAt ?? 0,
      delivered: reminder?.delivered,
    };
  }
  const elapsed = now - route.routedAt;
  if (elapsed >= delayMs) return { kind: "due" };
  return {
    kind: "waiting",
    minutesLeft: Math.max(0, Math.ceil((delayMs - elapsed) / 60_000)),
  };
}

/** Short human label for a reminder status — the CSV's reminder column. */
export function reminderStatusLabel(
  status: ReturnType<typeof routeReminderStatus>,
): string {
  if (!status) return "confirmed";
  if (status.kind === "reminded") {
    return status.delivered === false
      ? `reminder failed at ${new Date(status.at).toISOString()}`
      : `reminder sent at ${new Date(status.at).toISOString()}`;
  }
  if (status.kind === "due") return "reminder due now";
  return `reminder in ${status.minutesLeft}m`;
}
