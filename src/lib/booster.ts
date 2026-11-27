/**
 * Win-Rate Booster framework.
 *
 * Three cooperating, purely-computed mechanisms (no mock, no simulation —
 * every input comes from REAL settled trades recorded by the machine):
 *
 *  1. Adaptive agent weighting — each of the 17 AI agents' votes is scaled by
 *     its own realized accuracy on settled trades for the active context.
 *     Agents proven wrong are demoted toward 0.5×; agents proven right are
 *     promoted toward 2×. Accuracy is shrunk toward the 50% baseline by a
 *     Laplace-style prior so a hot streak from 5 calls cannot dominate a
 *     board — real, honest statistics, not vibes.
 *
 *  2. Realized-band execution lock — the machine only auto-executes in NLP
 *     confidence bands whose OWN realized win rate (from settled trades)
 *     clears a target. If the 90-band hasn't proven ≥ target yet, the 90-band
 *     is held exactly like any other guard, and every hold is observable on
 *     Analytics.
 *
 *  3. Loss-streak circuit breaker — after N consecutive losses the machine
 *     drops to standby for a cooldown, then re-arms only on the re-arm band
 *     (90%+) until a win resets the streak. Caps drawdown; never increases
 *     size (no martingale — the breaker SHRINKS exposure).
 */

import type { AgentVote } from "@/lib/signal-engine";
import type { TradeStatusLike } from "@/lib/trade-outcome";

export const BOOSTER_DEFAULTS = {
  /** Master toggle. */
  enabled: true,
  /** Minimum NLP band the machine may execute while the booster is on. */
  minBand: "medium" as BoosterBand,
  /** Consecutive losses before the breaker trips. */
  maxLossStreak: 3,
  /** Standby duration after a trip, in ms (default 5 minutes). */
  cooldownMs: 5 * 60_000,
  /** Realized win rate a band must prove before the machine trades in it. */
  bandTargetWinRate: 70,
} as const;

/** NLP confidence bands (mirror the calibration language in signal-engine). */
export type BoosterBand = "low" | "medium" | "highest";

export const BAND_FLOOR: Record<BoosterBand, number> = {
  low: 70,
  medium: 90,
  highest: 95,
};

export const BAND_LABEL: Record<BoosterBand, string> = {
  low: "70–89% credible",
  medium: "90–94% high",
  highest: "95%+ very high",
};

/** Which band a calibrated consensus value falls into. */
export function bandOf(consensus: number): BoosterBand {
  if (consensus >= BAND_FLOOR.highest) return "highest";
  if (consensus >= BAND_FLOOR.medium) return "medium";
  return "low";
}

/** Everything the booster derives from real settled trades in one shape. */
export interface BoosterContext {
  /** Adaptive per-agent vote weights (1.0 until history exists). */
  weights: Record<string, number>;
  /** Realized win rate per NLP band + unlock decisions. */
  bandStats: BandStats[];
  /** Loss-streak circuit-breaker state over the full history. */
  breaker: BreakerState;
}

// ---------------------------------------------------------------------------
// 1) Adaptive agent weighting
// ---------------------------------------------------------------------------

export interface BoosterSignalLike {
  tradeId?: string;
  agents: Pick<AgentVote, "name" | "vote" | "confidence">[];
}

export interface BoosterTradeLike {
  id: string;
  direction: string;
  status: TradeStatusLike;
  broker: string;
  accountType: string;
  /** Real expiry of the trade (seconds) — keys the per-timeframe blend. */
  expirySeconds?: number;
}

/** Weight bounds — wrong agents are demoted, never erased (they may regress). */
export const MIN_AGENT_WEIGHT = 0.5;
export const MAX_AGENT_WEIGHT = 2.0;

/**
 * Realized accuracy per agent from settled trades (same join semantics as
 * computeAgentAccuracy), filtered to the active broker/account context.
 */
function agentAccuracy(
  signals: BoosterSignalLike[],
  byId: ReadonlyMap<string, BoosterTradeLike>,
  broker: string,
  accountType: string,
  expirySeconds?: number,
): Map<string, { correct: number; total: number }> {
  const acc = new Map<string, { correct: number; total: number }>();
  for (const s of signals) {
    if (!s.tradeId) continue;
    const trade = byId.get(s.tradeId);
    if (!trade || trade.status === "open" || trade.status === "void") continue;
    if (broker !== "all" && trade.broker !== broker) continue;
    if (accountType !== "all" && trade.accountType !== accountType) continue;
    // Optional per-timeframe slice — only trades on the ACTIVE timeframe.
    if (expirySeconds != null && trade.expirySeconds !== expirySeconds) continue;
    for (const a of s.agents) {
      if (a.vote === "HOLD") continue;
      const st = acc.get(a.name) ?? { correct: 0, total: 0 };
      st.total += 1;
      if ((a.vote === trade.direction) === (trade.status === "win")) st.correct += 1;
      acc.set(a.name, st);
    }
  }
  return acc;
}

/** Laplace-smoothed accuracy — 3 prior pseudo-calls at the 50% baseline. */
export function smoothedAccuracy(correct: number, total: number, prior = 3): number {
  return (correct + prior / 2) / (total + prior);
}

/**
 * Weight per agent from realized accuracy: 50% baseline → 1.0×, ~67% → 1.5×,
 * ~83% → 2.0× (clamped), ~33% → 0.5× (clamped). Linear around the baseline,
 * clamped to bounds — an agent at the 50% coin-flip baseline keeps its full
 * vote; only REALIZED edge above (or below) the baseline moves its weight.
 */
export function weightFromAccuracy(accuracy: number): number {
  const w = 1.0 + (accuracy - 0.5) * 3;
  return Math.min(MAX_AGENT_WEIGHT, Math.max(MIN_AGENT_WEIGHT, w));
}

export function computeAgentWeights(
  signals: BoosterSignalLike[],
  settled: BoosterTradeLike[],
  broker: string,
  accountType: string,
  /** Active timeframe expiry (seconds) — enables the per-timeframe blend. */
  expirySeconds?: number,
): Record<string, number> {
  const byId = new Map(settled.map((t) => [t.id, t]));
  const acc = agentAccuracy(signals, byId, broker, accountType);
  const accTf =
    expirySeconds != null
      ? agentAccuracy(signals, byId, broker, accountType, expirySeconds)
      : null;
  const weights: Record<string, number> = {};
  for (const [name, st] of acc) {
    let accuracy = smoothedAccuracy(st.correct, st.total);
    // Per-timeframe blend — once the agent has ≥5 settled calls ON the
    // active timeframe, half its weight comes from that timeframe's own
    // realized record: agents proven accurate on THIS pair/timeframe gain
    // voting power, agents proven wrong on it lose power. Below the sample
    // floor the context accuracy stands alone (no noise from tiny samples).
    const tf = accTf?.get(name);
    if (tf && tf.total >= 5) {
      accuracy = (accuracy + smoothedAccuracy(tf.correct, tf.total)) / 2;
    }
    weights[name] = Math.round(weightFromAccuracy(accuracy) * 100) / 100;
  }
  return weights;
}

/**
 * Scale one agent's confidence by its adaptive weight (bounded 1..100).
 * NEURAL_NETWORK is excluded — it is the meta-arbiter, not a learned agent;
 * re-weighting it would double-count the sub-votes it already aggregates.
 */
export function applyAgentWeights(
  board: Pick<AgentVote, "name" | "vote" | "confidence">[],
  weights: Record<string, number>,
): Pick<AgentVote, "name" | "vote" | "confidence">[] {
  return board.map((a) => ({
    ...a,
    confidence:
      a.name === "NEURAL_NETWORK"
        ? a.confidence
        : Math.min(100, Math.max(1, Math.round(a.confidence * (weights[a.name] ?? 1)))),
  }));
}

// ---------------------------------------------------------------------------
// 2) Realized-band execution lock
// ---------------------------------------------------------------------------

export interface BandStats {
  band: BoosterBand;
  label: string;
  trades: number;
  winRate: number;
  net: number;
  /** Whether the machine may execute in this band under the booster. */
  unlocked: boolean;
}

/**
 * Win rate per NLP band from settled trades, with the unlock decision under
 * the realized-band execution lock. A band with too few settled trades to be
 * statistically meaningful (< 5) stays LOCKED — the machine does not trade a
 * band the operator's own history hasn't validated yet.
 */
export function computeBandStats(
  settled: (BoosterTradeLike & { confidence: number; result: number })[],
  targetWinRate = BOOSTER_DEFAULTS.bandTargetWinRate,
): BandStats[] {
  const bands: BoosterBand[] = ["low", "medium", "highest"];
  return bands.map((band) => {
    const inBand = settled.filter((t) => bandOf(t.confidence) === band);
    const wins = inBand.filter((t) => t.status === "win").length;
    const net = inBand.reduce((s, t) => s + t.result, 0);
    const winRate = inBand.length ? (wins / inBand.length) * 100 : 0;
    return {
      band,
      label: BAND_LABEL[band],
      trades: inBand.length,
      winRate: Math.round(winRate * 10) / 10,
      net: Math.round(net * 100) / 100,
      unlocked: inBand.length >= 5 && winRate >= targetWinRate,
    };
  });
}

export interface BandLock {
  blocked: boolean;
  reason: "band" | null;
  /** The band floor the consensus failed to reach (or the band's own lock). */
  floor: number | null;
  detail: string | null;
}

/**
 * Realized-band execution gate. Blocks when the consensus is below the
 * operator's minimum band OR the band's own realized win rate hasn't proven
 * the target. `bandStats` comes from computeBandStats on settled trades.
 */
export function bandLockCheck(
  consensus: number,
  minBand: BoosterBand,
  bandStats: BandStats[] | null,
): BandLock {
  const band = bandOf(consensus);
  if (band < minBand) {
    // Band ordering is low < medium < highest by floor.
    const order: BoosterBand[] = ["low", "medium", "highest"];
    if (order.indexOf(band) < order.indexOf(minBand)) {
      return {
        blocked: true,
        reason: "band",
        floor: BAND_FLOOR[minBand],
        detail: `Booster band lock — ${Math.round(consensus)}% is below the ${BAND_LABEL[minBand]} minimum.`,
      };
    }
  }
  const stats = bandStats?.find((b) => b.band === band);
  if (stats && !stats.unlocked) {
    return {
      blocked: true,
      reason: "band",
      floor: BAND_FLOOR[band],
      detail:
        stats.trades < 5
          ? `Booster band lock — the ${BAND_LABEL[band]} band needs ≥5 settled trades before the machine trades it (${stats.trades} so far).`
          : `Booster band lock — the ${BAND_LABEL[band]} band is realizing ${stats.winRate}% wins (target ${BOOSTER_DEFAULTS.bandTargetWinRate}%). Machine holds.`,
    };
  }
  return { blocked: false, reason: null, floor: null, detail: null };
}

// ---------------------------------------------------------------------------
// 3) Loss-streak circuit breaker
// ---------------------------------------------------------------------------

export interface BreakerState {
  /** Consecutive losses since the last win. */
  consecutiveLosses: number;
  /** Epoch ms until which the machine is on standby after a trip (0 = armed). */
  coolUntil: number;
  /** While tripped, only this band may re-arm the machine. */
  rearmBand: BoosterBand | null;
  /** Total trips — surfaced on Analytics. */
  trips: number;
}

export const INITIAL_BREAKER: BreakerState = {
  consecutiveLosses: 0,
  coolUntil: 0,
  rearmBand: null,
  trips: 0,
};

/**
 * Fold one settled trade into the breaker state. A loss extends the streak;
 * reaching the max trips the breaker (standby + 90% re-arm). A win resets.
 */
export function nextBreakerState(
  prev: BreakerState,
  outcome: "win" | "loss",
  now = Date.now(),
  maxLossStreak = BOOSTER_DEFAULTS.maxLossStreak,
  cooldownMs = BOOSTER_DEFAULTS.cooldownMs,
): BreakerState {
  if (outcome === "win") {
    // A win re-arms a tripped breaker only if it came through the re-arm band
    // — enforcement lives in breakerGate; the reset itself is unconditional.
    return { ...prev, consecutiveLosses: 0, coolUntil: 0, rearmBand: null };
  }
  const streak = prev.consecutiveLosses + 1;
  if (streak >= maxLossStreak) {
    return {
      consecutiveLosses: streak,
      coolUntil: now + cooldownMs,
      rearmBand: "medium",
      trips: prev.trips + 1,
    };
  }
  return { ...prev, consecutiveLosses: streak };
}

export interface BreakerGate {
  blocked: boolean;
  reason: "cooldown" | "rearm" | null;
  detail: string | null;
}

/**
 * Circuit-breaker gate for a would-be execution. Blocks during the cooldown
 * and, after it, until a signal in the re-arm band (90%+) arrives.
 */
export function breakerGateCheck(
  state: BreakerState,
  consensus: number,
  now = Date.now(),
): BreakerGate {
  if (state.coolUntil > now) {
    const mins = Math.max(1, Math.ceil((state.coolUntil - now) / 60_000));
    return {
      blocked: true,
      reason: "cooldown",
      detail: `Loss-streak breaker — ${state.consecutiveLosses} losses in a row. Machine on standby for ${mins} min.`,
    };
  }
  if (state.rearmBand) {
    const floor = BAND_FLOOR[state.rearmBand];
    if (consensus < floor) {
      return {
        blocked: true,
        reason: "rearm",
        detail: `Loss-streak breaker re-arm — waiting for a ${BAND_LABEL[state.rearmBand]} signal (current ${Math.round(consensus)}%).`,
      };
    }
  }
  return { blocked: false, reason: null, detail: null };
}

/** Neutralize the breaker after "Reset today" or a manual re-arm. */
export function resetBreaker(): BreakerState {
  return { ...INITIAL_BREAKER };
}

/**
 * Derive the breaker state from the FULL settled-trade history (oldest →
 * newest). Because the state is a pure function of real settled outcomes it
 * needs no persistence — the reactive trades subscription re-derives it on
 * every settlement, with no mock, no client-side drift and no lost state.
 */
export function deriveBreakerState(
  settledAsc: { status: TradeStatusLike; closedAt?: number }[],
  maxLossStreak = BOOSTER_DEFAULTS.maxLossStreak,
  cooldownMs = BOOSTER_DEFAULTS.cooldownMs,
): BreakerState {
  let streak = 0;
  let trips = 0;
  let coolUntil = 0;
  let pendingRearm = false;
  for (const t of settledAsc) {
    if (t.status === "win") {
      streak = 0;
      pendingRearm = false;
      continue;
    }
    if (t.status === "loss") {
      streak += 1;
      if (streak >= maxLossStreak) {
        trips += 1;
        streak = 0;
        pendingRearm = true;
        coolUntil = (t.closedAt ?? Date.now()) + cooldownMs;
      }
    }
  }
  return {
    consecutiveLosses: streak,
    coolUntil,
    rearmBand: pendingRearm ? "medium" : null,
    trips,
  };
}
