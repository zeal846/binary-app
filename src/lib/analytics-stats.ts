/**
 * Pure analytics math extracted from the Analytics page — all the summary,
 * timeframe, agent-accuracy and payout-guard computations, unit-testable in
 * plain Node. The page calls these inside useMemo with the same deps as before.
 */
import { BROKERS, CONFIDENCE_GUIDE, TIMEFRAMES } from "@/convex/lib/constants";
import { payoutForTimeframeIndex } from "@/lib/trading-utils";

/** Structural trade shape the analytics math needs (Convex docs fit this). */
export interface SettledTradeLike {
  _id: string;
  status: string;
  result: number;
  openedAt: number;
  expirySeconds: number;
  broker: string;
  accountType: string;
  direction: string;
  confidence: number;
  /** Agent-weight share opposing the entry direction at open (0-100). */
  dissent?: number;
  /** How the trade was executed — auto (non-physical) or manual (physical). */
  mode?: string;
  /** Live ATR volatility ratio at open — for regime bucketing. */
  entryVolatility?: number;
}

export interface SignalLike {
  tradeId?: string | null;
  agents: { name: string; vote: string }[];
}

export interface GuardEventLike {
  direction: string;
  payout: number;
  minPayout: number;
  consensus: number;
  at: number;
  /** Why the machine held — payout guard (default), dissent/spike guard, a Win-Rate Booster hold, or the band guard. */
  reason?: "payout" | "dissent" | "spike" | "booster" | "band";
}

export interface AnalyticsStats {
  total: number;
  wins: number;
  losses: number;
  winRate: number;
  net: number;
  grossWin: number;
  grossLoss: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  avgConfWin: number;
  avgConfLoss: number;
  curve: { i: number; equity: number }[];
  maxDd: number;
  best: number;
  worst: number;
}

/** Summary metrics over the (already scoped + sorted) settled trades. */
export function computeAnalyticsStats(settled: SettledTradeLike[]): AnalyticsStats {
  const wins = settled.filter((tr) => tr.status === "win");
  const losses = settled.filter((tr) => tr.status === "loss");
  const grossWin = wins.reduce((s, tr) => s + tr.result, 0);
  const grossLoss = Math.abs(losses.reduce((s, tr) => s + tr.result, 0));
  const net = settled.reduce((s, tr) => s + tr.result, 0);

  // cumulative equity + max drawdown + streaks (pure folds)
  const curve = settled.reduce<{ i: number; equity: number }[]>(
    (acc, tr) => {
      const prev = acc[acc.length - 1]?.equity ?? 0;
      return [
        ...acc,
        { i: acc.length + 1, equity: Math.round((prev + tr.result) * 100) / 100 },
      ];
    },
    [],
  );
  const equityRun = settled.reduce(
    (acc, tr) => {
      const eq = acc.last + tr.result;
      const peak = Math.max(acc.peak, eq);
      return {
        last: eq,
        peak,
        dd: Math.min(acc.dd, eq - peak),
      };
    },
    { last: 0, peak: 0, dd: 0 },
  );
  const streakRun = settled.reduce(
    (acc, tr) => {
      const streak =
        tr.status === "win"
          ? acc.streak >= 0
            ? acc.streak + 1
            : 1
          : acc.streak <= 0
            ? acc.streak - 1
            : -1;
      return {
        streak,
        best: Math.max(acc.best, streak),
        worst: Math.min(acc.worst, streak),
      };
    },
    { streak: 0, best: 0, worst: 0 },
  );

  const avgConfWin =
    wins.length > 0
      ? wins.reduce((s, tr) => s + tr.confidence, 0) / wins.length
      : 0;
  const avgConfLoss =
    losses.length > 0
      ? losses.reduce((s, tr) => s + tr.confidence, 0) / losses.length
      : 0;

  return {
    total: settled.length,
    wins: wins.length,
    losses: losses.length,
    winRate: settled.length ? (wins.length / settled.length) * 100 : 0,
    net,
    grossWin,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    avgConfWin,
    avgConfLoss,
    curve,
    maxDd: equityRun.dd,
    best: streakRun.best,
    worst: streakRun.worst,
  };
}

/**
 * Win rate + net P&L per confidence-guide tier. Trades are bucketed by their
 * entry consensus against the guide levels (70/75/80/85/90) — a trade at 84
 * lands in the 80–84 bucket, a trade at 91 in the 90+ bucket. Empty buckets
 * are filtered out.
 */
export function computeByConfidenceTier(
  settled: SettledTradeLike[],
): { name: string; winRate: number; trades: number; net: number }[] {
  const levels = [...CONFIDENCE_GUIDE, 100] as const;
  const buckets = levels.map((top, i) => ({
    name: i === 0 ? `<${top}%` : i === levels.length - 1 ? `${levels[i - 1]}+%` : `${levels[i - 1]}–${top - 1}%`,
    min: i === 0 ? -Infinity : levels[i - 1],
    max: top,
  }));
  return buckets
    .map((b) => {
      const inBucket = settled.filter(
        (tr) => tr.confidence >= b.min && tr.confidence < b.max,
      );
      const wins = inBucket.filter((tr) => tr.status === "win").length;
      const net = inBucket.reduce((s, tr) => s + tr.result, 0);
      return {
        name: b.name,
        winRate: inBucket.length ? (wins / inBucket.length) * 100 : 0,
        trades: inBucket.length,
        net: Math.round(net * 100) / 100,
      };
    })
    .filter((x) => x.trades > 0);
}

/**
 * Win rate + net P&L per dissent band. Trades are bucketed by the agent-weight
 * share that opposed the entry direction at open — proving whether split
 * boards (high dissent) lose more than near-unanimous setups. Trades without
 * a recorded dissent (legacy) fall into the 0–9% band.
 */
/**
 * Win rate + net P&L per market-regime band. Trades are bucketed by the
 * volatility ratio recorded at open — calm (<0.85×), normal (0.85–1.15×) or
 * choppy (>1.15×) — proving whether choppy markets punish entries. Trades
 * without a recorded volatility (legacy) fall into the normal band.
 */
export function computeByVolatility(
  settled: SettledTradeLike[],
): { name: string; winRate: number; trades: number; net: number }[] {
  const bands = [
    { name: "Calm <0.85×", min: 0, max: 0.85 },
    { name: "Normal 0.85–1.15×", min: 0.85, max: 1.15 },
    { name: "Choppy >1.15×", min: 1.15, max: Infinity },
  ];
  return bands
    .map((b) => {
      const inBand = settled.filter((tr) => {
        const v = tr.entryVolatility ?? 1;
        return v >= b.min && v < b.max;
      });
      const wins = inBand.filter((tr) => tr.status === "win").length;
      const net = inBand.reduce((s, tr) => s + tr.result, 0);
      return {
        name: b.name,
        winRate: inBand.length ? (wins / inBand.length) * 100 : 0,
        trades: inBand.length,
        net: Math.round(net * 100) / 100,
      };
    })
    .filter((x) => x.trades > 0);
}

/**
 * Volatility regime readout for the analytics header — the average
 * entry-volatility ratio across settled trades and its regime label.
 * Returns null when no trade has a recorded volatility yet.
 */
export function computeVolatilityRegime(
  settled: SettledTradeLike[],
): { label: "Calm" | "Normal" | "Choppy"; avgVol: number; samples: number } | null {
  const withVol = settled.filter((tr) => typeof tr.entryVolatility === "number");
  if (withVol.length === 0) return null;
  const avgVol =
    withVol.reduce((s, tr) => s + (tr.entryVolatility ?? 1), 0) / withVol.length;
  const label = avgVol < 0.85 ? "Calm" : avgVol > 1.15 ? "Choppy" : "Normal";
  return { label, avgVol: Math.round(avgVol * 100) / 100, samples: withVol.length };
}

export function computeByDissent(
  settled: SettledTradeLike[],
): { name: string; winRate: number; trades: number; net: number }[] {
  const bands = [
    { name: "0–9%", min: 0, max: 9 },
    { name: "10–19%", min: 10, max: 19 },
    { name: "20–29%", min: 20, max: 29 },
    { name: "30–39%", min: 30, max: 39 },
    { name: "40%+", min: 40, max: 100 },
  ];
  return bands
    .map((b) => {
      const inBand = settled.filter(
        (tr) => (tr.dissent ?? 0) >= b.min && (tr.dissent ?? 0) <= b.max,
      );
      const wins = inBand.filter((tr) => tr.status === "win").length;
      const net = inBand.reduce((s, tr) => s + tr.result, 0);
      return {
        name: b.name,
        winRate: inBand.length ? (wins / inBand.length) * 100 : 0,
        trades: inBand.length,
        net: Math.round(net * 100) / 100,
      };
    })
    .filter((x) => x.trades > 0);
}

/** Win rate + net P&L per broker (labels from the supported roster). */
export function computeByBroker(
  settled: SettledTradeLike[],
): { id: string; label: string; winRate: number; trades: number; net: number }[] {
  const groups = new Map<string, { wins: number; total: number; net: number }>();
  for (const tr of settled) {
    const g = groups.get(tr.broker) ?? { wins: 0, total: 0, net: 0 };
    g.total += 1;
    if (tr.status === "win") g.wins += 1;
    g.net += tr.result;
    groups.set(tr.broker, g);
  }
  return [...groups.entries()]
    .map(([id, g]) => ({
      id,
      label: BROKERS.find((b) => b.id === id)?.label ?? id.toUpperCase(),
      winRate: g.total ? (g.wins / g.total) * 100 : 0,
      trades: g.total,
      net: Math.round(g.net * 100) / 100,
    }))
    .sort((a, b) => b.trades - a.trades);
}

/** Win rate + net P&L per expiry timeframe (empty buckets filtered out). */
export function computeByTimeframe(
  settled: SettledTradeLike[],
): { name: string; winRate: number; trades: number; net: number }[] {
  const groups = new Map<number, { wins: number; total: number; net: number }>();
  for (const tr of settled) {
    const g = groups.get(tr.expirySeconds) ?? { wins: 0, total: 0, net: 0 };
    g.total += 1;
    if (tr.status === "win") g.wins += 1;
    g.net += tr.result;
    groups.set(tr.expirySeconds, g);
  }
  return TIMEFRAMES.map((tf) => {
    const g = groups.get(tf.seconds);
    return {
      name: tf.label,
      winRate: g ? (g.wins / g.total) * 100 : 0,
      trades: g?.total ?? 0,
      net: Math.round((g?.net ?? 0) * 100) / 100,
    };
  }).filter((x) => x.trades > 0);
}

/** Win rate + net P&L split by execution mode (auto vs manual). */
export function computeByMode(
  settled: SettledTradeLike[],
): { mode: string; label: string; trades: number; wins: number; winRate: number; net: number }[] {
  const groups = new Map<string, { trades: number; wins: number; net: number }>();
  for (const tr of settled) {
    const mode = tr.mode === "manual" ? "manual" : "auto";
    const g = groups.get(mode) ?? { trades: 0, wins: 0, net: 0 };
    g.trades += 1;
    if (tr.status === "win") g.wins += 1;
    g.net += tr.result;
    groups.set(mode, g);
  }
  return (["auto", "manual"] as const)
    .map((mode) => {
      const g = groups.get(mode);
      return {
        mode,
        label: mode === "manual" ? "Manual" : "Auto",
        trades: g?.trades ?? 0,
        wins: g?.wins ?? 0,
        winRate: g?.trades ? (g.wins / g.trades) * 100 : 0,
        net: g?.net ?? 0,
      };
    })
    .filter((x) => x.trades > 0);
}

/** Per-agent accuracy on traded signals, sorted best → worst. */
export function computeAgentAccuracy(
  signals: SignalLike[],
  byId: ReadonlyMap<string, SettledTradeLike>,
  broker: string,
  acctType: string,
): { name: string; accuracy: number; calls: number }[] {
  const acc = new Map<string, { correct: number; total: number }>();
  for (const s of signals) {
    if (!s.tradeId) continue;
    const trade = byId.get(s.tradeId);
    if (!trade || trade.status === "open" || trade.status === "void") continue;
    if (broker !== "all" && trade.broker !== broker) continue;
    if (acctType !== "all" && trade.accountType !== acctType) continue;
    for (const a of s.agents) {
      if (a.vote === "HOLD") continue;
      const st = acc.get(a.name) ?? { correct: 0, total: 0 };
      st.total += 1;
      if ((a.vote === trade.direction) === (trade.status === "win")) st.correct += 1;
      acc.set(a.name, st);
    }
  }
  return [...acc.entries()]
    .map(([name, st]) => ({
      name,
      accuracy: st.total ? (st.correct / st.total) * 100 : 0,
      calls: st.total,
    }))
    .sort((a, b) => b.accuracy - a.accuracy);
}

export interface SessionStats {
  count: number;
  wins: number;
  losses: number;
  net: number;
  winRate: number;
}

/** Today's session within the current scope. */
export function computeTodayStats(settled: SettledTradeLike[]): SessionStats {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const dayStart = d.getTime();
  const today = settled.filter((tr) => tr.openedAt >= dayStart);
  const wins = today.filter((tr) => tr.status === "win").length;
  const net = today.reduce((s, tr) => s + tr.result, 0);
  return {
    count: today.length,
    wins,
    losses: today.length - wins,
    net,
    winRate: today.length ? (wins / today.length) * 100 : 0,
  };
}

/**
 * Average entry dissent per day over the last 7 days — reveals whether split
 * boards cluster on particular days (labels are short weekday names). Days
 * with no trades read 0.
 */
export function computeDissentByDay(
  settled: SettledTradeLike[],
): { name: string; dissent: number }[] {
  const days: { name: string; dissent: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const start = d.getTime();
    const end = start + 86_400_000;
    const inDay = settled.filter((tr) => tr.openedAt >= start && tr.openedAt < end);
    const avg = inDay.length
      ? inDay.reduce((s, tr) => s + (tr.dissent ?? 0), 0) / inDay.length
      : 0;
    days.push({
      name: d.toLocaleDateString("en-US", { weekday: "short" }),
      dissent: Math.round(avg),
    });
  }
  return days;
}

/** Last 7 days net P&L (labels are short weekday names). */
export function computeByDay(
  settled: SettledTradeLike[],
): { name: string; net: number }[] {
  const days: { name: string; net: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const start = d.getTime();
    const end = start + 86_400_000;
    const net = settled
      .filter((tr) => tr.openedAt >= start && tr.openedAt < end)
      .reduce((s, tr) => s + tr.result, 0);
    days.push({
      name: d.toLocaleDateString("en-US", { weekday: "short" }),
      net: Math.round(net * 100) / 100,
    });
  }
  return days;
}

/** Guard holds filtered by direction + timeframe (from the URL params). */
export function computeGuardFiltered(
  guardEvents: GuardEventLike[],
  guardDir: string,
  guardTf: string,
): GuardEventLike[] {
  return guardEvents.filter((g) => {
    if (guardDir !== "all" && g.direction !== guardDir) return false;
    if (guardTf !== "all") {
      const idx = TIMEFRAMES.findIndex((tf) => tf.id === guardTf);
      if (idx < 0 || g.payout !== payoutForTimeframeIndex(idx)) return false;
    }
    return true;
  });
}

export interface GuardStats {
  total: number;
  buys: number;
  sells: number;
  avgConsensus: number;
  avgGap: number;
}

export function computeGuardStats(guardFiltered: GuardEventLike[]): GuardStats {
  const total = guardFiltered.length;
  const buys = guardFiltered.filter((g) => g.direction === "BUY").length;
  const avgConsensus = total
    ? guardFiltered.reduce((s, g) => s + g.consensus, 0) / total
    : 0;
  // The payout gap only means something for payout-guard holds — dissent
  // and spike holds can happen while the payout is fine, so they'd skew it.
  const payoutHolds = guardFiltered.filter(
    (g) => g.reason !== "dissent" && g.reason !== "spike" && g.reason !== "band",
  );
  const avgGap = payoutHolds.length
    ? payoutHolds.reduce((s, g) => s + (g.minPayout - g.payout), 0) /
      payoutHolds.length
    : 0;
  return { total, buys, sells: total - buys, avgConsensus, avgGap };
}

export function computeGuardByDay(
  guardFiltered: GuardEventLike[],
): { name: string; holds: number }[] {
  const days: { name: string; holds: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const start = d.getTime();
    const end = start + 86_400_000;
    days.push({
      name: d.toLocaleDateString("en-US", { weekday: "short" }),
      holds: guardFiltered.filter((g) => g.at >= start && g.at < end).length,
    });
  }
  return days;
}

export function computeGuardByTimeframe(
  guardFiltered: GuardEventLike[],
): { name: string; payout: number; holds: number }[] {
  const counts = new Map<number, number>();
  for (const g of guardFiltered) {
    counts.set(g.payout, (counts.get(g.payout) ?? 0) + 1);
  }
  return TIMEFRAMES.map((tf, i) => ({
    name: tf.label,
    payout: payoutForTimeframeIndex(i),
    holds: counts.get(payoutForTimeframeIndex(i)) ?? 0,
  })).filter((x) => x.holds > 0);
}

export interface GuardSavings {
  riskAvoided: number;
  expectedSaved: number;
  /** Payout-guard holds within the scope. */
  payoutHolds: number;
  /** Dissent-guard holds within the scope. */
  dissentHolds: number;
  /** Risk that dissent holds alone kept out of harm's way. */
  dissentRiskAvoided: number;
  /** Expected loss avoided by dissent holds alone. */
  dissentExpectedSaved: number;
  /** Spike-guard holds within the scope. */
  spikeHolds: number;
  /** Win-Rate Booster holds within the scope (breaker + band lock). */
  boosterHolds: number;
  /** Risk that booster holds alone kept out of harm's way. */
  boosterRiskAvoided: number;
  /** Expected loss avoided by booster holds alone. */
  boosterExpectedSaved: number;
  /** Risk that spike holds alone kept out of harm's way. */
  spikeRiskAvoided: number;
  /** Expected loss avoided by spike holds alone. */
  spikeExpectedSaved: number;
}

/**
 * How much the guards have kept out of harm's way: every held setup would
 * have risked the configured stake, and at the user's win rate most of it
 * would have been lost. Split by hold reason (payout guard vs dissent guard)
 * so each guard's contribution is visible on the analytics page.
 */
export function computeGuardSavings(
  guardFiltered: GuardEventLike[],
  riskAmount: number,
  winRate: number,
): GuardSavings {
  const payoutHolds = guardFiltered.filter(
    (g) =>
      g.reason !== "dissent" &&
      g.reason !== "spike" &&
      g.reason !== "booster" &&
      g.reason !== "band",
  ).length;
  const dissentHolds = guardFiltered.filter((g) => g.reason === "dissent").length;
  const spikeHolds = guardFiltered.filter((g) => g.reason === "spike").length;
  const boosterHolds = guardFiltered.filter((g) => g.reason === "booster").length;
  const riskAvoided = guardFiltered.length * riskAmount;
  const expectedSaved = riskAvoided * (1 - winRate / 100);
  const dissentRiskAvoided = dissentHolds * riskAmount;
  const dissentExpectedSaved = dissentRiskAvoided * (1 - winRate / 100);
  const spikeRiskAvoided = spikeHolds * riskAmount;
  const spikeExpectedSaved = spikeRiskAvoided * (1 - winRate / 100);
  const boosterRiskAvoided = boosterHolds * riskAmount;
  const boosterExpectedSaved = boosterRiskAvoided * (1 - winRate / 100);
  return {
    riskAvoided,
    expectedSaved,
    payoutHolds,
    dissentHolds,
    dissentRiskAvoided,
    dissentExpectedSaved,
    spikeHolds,
    spikeRiskAvoided,
    spikeExpectedSaved,
    boosterHolds,
    boosterRiskAvoided,
    boosterExpectedSaved,
  };
}

/**
 * Per-day expected loss avoided over the last 30 days (rough estimate using
 * today's risk amount and the current all-time win rate).
 */
export function computeSavingsByDay(
  guardFiltered: GuardEventLike[],
  riskAmount: number,
  winRate: number,
): { name: string; holds: number; saved: number }[] {
  const days: { name: string; holds: number; saved: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const start = d.getTime();
    const end = start + 86_400_000;
    const holds = guardFiltered.filter((g) => g.at >= start && g.at < end).length;
    days.push({
      name: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      holds,
      saved: Math.round(holds * riskAmount * (1 - winRate / 100) * 100) / 100,
    });
  }
  return days;
}
