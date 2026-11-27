/**
 * Pure, framework-free stats for the trading terminal — extracted from
 * use-trading-terminal.ts so the math is unit-testable in plain Node.
 */

/** Structural trade shape the terminal math needs (Convex docs fit this). */
export interface TradeLike {
  status: string;
  openedAt: number;
  result: number;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Milliseconds since epoch at the start of the current local day. */
export const getStartOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Number of executions opened since `since` (ms epoch). */
export function computeOrdersToday(trades: TradeLike[], since: number): number {
  return trades.filter((tr) => tr.openedAt >= since).length;
}

export interface SessionStats {
  count: number;
  wins: number;
  losses: number;
  net: number;
  winRate: number;
}

/** Settled-trade P&L summary since `since` (the session window start). */
export function computePnlToday(trades: TradeLike[], since: number): SessionStats {
  const today = trades.filter(
    (x) => x.status !== "open" && x.status !== "void" && x.openedAt >= since,
  );
  const wins = today.filter((x) => x.status === "win").length;
  const losses = today.length - wins;
  const net = today.reduce((s, x) => s + x.result, 0);
  return {
    count: today.length,
    wins,
    losses,
    net,
    winRate: today.length ? (wins / today.length) * 100 : 0,
  };
}

/**
 * One-line session P&L summary for the all-brokers strip:
 * `+$12.40 · 3 trades · 67% win rate` (or a zero-state). Pure string builder.
 */
export function sessionPnlLine(stats: SessionStats): string {
  if (stats.count === 0) return "no settled trades this session";
  const sign = stats.net > 0 ? "+" : stats.net < 0 ? "-" : "";
  return `${sign}$${Math.abs(round2(stats.net)).toFixed(2)} · ${stats.count} ${
    stats.count === 1 ? "trade" : "trades"
  } · ${Math.round(stats.winRate)}% win rate`;
}

/** Per-broker session P&L — every broker's settled net/count/win rate since `since`. */
export function sessionPnlByBroker(
  trades: (TradeLike & { broker?: string; brokerLabel?: string })[],
  since: number,
): (SessionStats & { broker: string; label: string })[] {
  const groups = new Map<
    string,
    { label: string; count: number; wins: number; net: number }
  >();
  for (const tr of trades) {
    if (tr.status === "open" || tr.status === "void" || tr.openedAt < since) continue;
    const id = tr.broker ?? "unknown";
    const g = groups.get(id) ?? { label: tr.brokerLabel ?? id.toUpperCase(), count: 0, wins: 0, net: 0 };
    g.count += 1;
    if (tr.status === "win") g.wins += 1;
    g.net += tr.result;
    groups.set(id, g);
  }
  return [...groups.entries()]
    .map(([broker, g]) => ({
      broker,
      label: g.label,
      count: g.count,
      wins: g.wins,
      losses: g.count - g.wins,
      net: round2(g.net),
      winRate: g.count ? (g.wins / g.count) * 100 : 0,
    }))
    .sort((a, b) => b.net - a.net);
}

/** All-time win rate across settled trades. */
export function computeAllTimeWinRate(trades: TradeLike[]): number {
  const settled = trades.filter(
    (x) => x.status !== "open" && x.status !== "void",
  );
  const wins = settled.filter((x) => x.status === "win").length;
  return settled.length ? (wins / settled.length) * 100 : 0;
}

export interface GuardSavings {
  holds: number;
  riskAvoided: number;
  expectedSaved: number;
}

/**
 * How much the payout guard has kept out of harm's way: every persisted hold
 * would have risked the configured stake, and at the all-time win rate most of
 * it would have been lost.
 */
export function computeGuardSavings(
  trades: TradeLike[],
  guards: { length: number },
  riskAmount: number,
): GuardSavings {
  const winRate = computeAllTimeWinRate(trades);
  const riskAvoided = guards.length * riskAmount;
  const expectedSaved = riskAvoided * (1 - winRate / 100);
  return { holds: guards.length, riskAvoided, expectedSaved };
}
