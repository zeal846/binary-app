import type { Direction } from "@/lib/trading-utils";
import type { AgentVote, Vote } from "@/lib/signal-engine";
import type { BoosterBand } from "@/lib/booster";

export type AccountType = "demo" | "live";
export type Mode = "auto" | "manual";
/**
 * Market feed source:
 *   - "simulated" → offline deterministic market (demo mode only, before the
 *     demo balance is synchronously matched to a connected broker).
 *   - "demo"      → dynamic real-time gold feed on the matched demo account
 *     (demo mode only, AFTER the demo balance syncs to a broker — auto-flips
 *     from "simulated" the moment the sync lands).
 *   - "live"      → dynamic real-time gold feed on the live account.
 */
export type FeedMode = "simulated" | "demo" | "live";

/** Trade-history filter — all trades or a single execution mode. */
export type HistoryModeFilter = "all" | "auto" | "manual";

/** Outcome of a settled trade — drives the last-result card + sounds. */
export interface LastResult {
  won: boolean;
  profit: number;
  amount: number;
  direction: Direction;
  at: number;
  pair: string;
}

/** One entry in the live signal log — a single analysis cycle of the ensemble. */
export interface SignalLogEntry {
  at: number;
  source: "heuristic" | "live";
  direction: Vote;
  consensus: number;
  threshold: number;
  passed: boolean;
  /** Dissent % of the board at this cycle (0-100). */
  dissent?: number;
  /** True when the gate cleared but the dissent guard held the entry. */
  dissentHeld?: boolean;
  /** True when the direction quality gate (trend/chop/stability) held it. */
  qualityHeld?: boolean;
  /** Why the quality gate held — trend misalignment, higher-TF oppose, chop, or direction instability. */
  qualityReason?: string;
  agents: { name: string; vote: Vote; confidence: number }[];
}

/** One guard hold — a would-be trade kept on standby by any guard. */
export interface GuardLogEntry {
  at: number;
  direction: Direction;
  consensus: number;
  payout: number;
  minPayout: number;
  /** Why the machine held — payout, dissent, spike, booster or band guard. */
  reason: "payout" | "dissent" | "spike" | "booster" | "band";
  /** Agent-weight share opposing the winning direction at the hold (0-100). */
  dissent?: number;
  /** Live volatility ratio at the hold — the spike guard's trigger. */
  volatility?: number;
}

export interface LiveBrainMeta {
  ok: boolean;
  error?: string;
  live?: string[];
  failed?: string[];
  gateway?: "vly" | "openrouter";
  elapsedMs?: number;
  at: number;
}

/** Settings patch persisted to Convex by the terminal. */
export interface SettingsPatch {
  broker?: string;
  pair?: string;
  timeframe?: string;
  riskAmount?: number;
  mode?: Mode;
  scanMode?: "dissemble" | "ensemble";
  strategy?: string;
  threshold?: number;
  confidenceGate?: number;
  /** ON/OFF toggle for the confidence consensus guide — when OFF, the guide is bypassed. */
  confidenceGuideEnabled?: boolean;
  /** Per-broker guide memory — each connected broker keeps its own gate. */
  confidenceByBroker?: Record<string, number>;
  /**
   * Per-timeframe guide memory — keyed `${broker}:${timeframe}`, each broker ×
   * timeframe context keeps its own gate (resolved before the broker default).
   */
  confidenceByTimeframe?: Record<string, number>;
  running?: boolean;
  feedMode?: string;
  /** Daily order budget toggle — ON (default) enforces the limit, OFF = unlimited. */
  dailyOrderBudgetEnabled?: boolean;
  dailyOrderLimit?: number;
  minPayout?: number;
  alertsEnabled?: boolean;
  /** Analytics pipeline playback speed (0.5 | 1 | 2). */
  playbackSpeed?: number;
  /** Trade-history mode filter (all | auto | manual). */
  historyModeFilter?: HistoryModeFilter;
  /** Dissent guard — hold when this % of agent weight opposes the winner. */
  maxDissent?: number;
  /** Per-broker dissent memory — each connected broker keeps its own cap. */
  maxDissentByBroker?: Record<string, number>;
  /**
   * Per-timeframe dissent memory — keyed `${broker}:${timeframe}`, each
   * broker × timeframe context keeps its own cap (resolved before broker).
   */
  maxDissentByTimeframe?: Record<string, number>;
  /** Strike-ahead spike guard — hold entries during live volatility spikes. */
  spikeGuardEnabled?: boolean;
  /** Live volatility ratio above which the spike guard holds (1.2–2.0). */
  spikeVolThreshold?: number;
  /** Win-Rate Booster master toggle — adaptive weights + band lock + breaker. */
  boosterEnabled?: boolean;
  /** Minimum NLP band the machine may execute under the booster. */
  boosterMinBand?: BoosterBand;
  /** Pullback entry — 60–300 s entries wait for a 0.5× retrace (OFF = direct fill). */
  pullbackEntryEnabled?: boolean;
  /** Quantora auto-trade — the app's own Rise/Fall engine is the entry source. */
  quantoraAutoEnabled?: boolean;
  /** GainzAlgo auto-trade — buy/sell signals from GainzAlgo charts drive entries. */
  gainzalgoAutoEnabled?: boolean;
  sessionStartAt?: number;
  dailyTarget?: number;
  dailyStop?: number;
  /** Unconfirmed routed-ticket reminder delay (minutes, 5–1440). */
  reminderDelayMinutes?: number;
  /** Per-broker override map — each broker can remind at its own pace. */
  reminderDelayByBroker?: Record<string, number>;
  /** Auto-route every execution to the broker ticket ledger when placed. */
  autoRoute?: boolean;
  /** News-filter gate — persisted so the MARKET SESSION UPDATE reports the real toggle. */
  newsFilterEnabled?: boolean;
  /** Session-gate toggle — hold outside the enabled sessions when ON. */
  sessionsGateEnabled?: boolean;
  /** Sessions the gate allows (ids like london / newyork / tokyo / sydney). */
  enabledSessions?: string[];
}

export type { AgentVote };
