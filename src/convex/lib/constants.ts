// Shared trading constants used by both the Convex backend and the UI.

// portalUrl = where the user actually signs in (cabinet URL for brokers that
// split the portal from the marketing site, e.g. InstaForex).
// depositUrl / withdrawUrl = direct funding pages inside the broker's cabinet.
// They may bounce to the login screen when a session isn't active (binary
// brokers expose no public API). Paths that could not be verified as live
// (Pocket Option deposit, InstaForex deposit/withdraw) point at the cabinet
// root, and the runtime `validateLinks` sweep auto-falls back to the cabinet
// root whenever a deep funding link stops resolving.
export const BROKERS = [
  {
    id: "pocketoption",
    label: "POCKET OPTION",
    domain: "pocketoption.com",
    portalUrl: "https://pocketoption.com/en/cabinet",
    depositUrl: "https://pocketoption.com/en/cabinet", // in-cabinet deposit modal
    withdrawUrl: "https://pocketoption.com/en/cabinet/withdrawal",
  },
  {
    id: "quotex",
    label: "QUOTEX",
    domain: "qxbroker.io",
    portalUrl: "https://qxbroker.io/en/sign-in",
    depositUrl: "https://qxbroker.io/en/deposit",
    withdrawUrl: "https://qxbroker.io/en/withdraw",
  },
  {
    id: "iqoption",
    label: "IQ OPTION",
    domain: "iqoption.com",
    portalUrl: "https://iqoption.com/en/login",
    depositUrl: "https://iqoption.com/en/deposit",
    withdrawUrl: "https://iqoption.com/en/withdrawal",
  },
  {
    id: "instaforex",
    label: "INSTAFOREX",
    domain: "cabinet.instaforex.org",
    portalUrl: "https://cabinet.instaforex.org/",
    depositUrl: "https://cabinet.instaforex.org/", // finance is inside the cabinet
    withdrawUrl: "https://cabinet.instaforex.org/",
  },
  {
    id: "exnova",
    label: "EXNOVA",
    domain: "exnova.com",
    portalUrl: "https://exnova.com/cabinet",
    depositUrl: "https://exnova.com/cabinet",
    withdrawUrl: "https://exnova.com/cabinet",
  },
  {
    id: "deriv",
    label: "DERIV",
    domain: "deriv.com",
    portalUrl: "https://app.deriv.com/",
    depositUrl: "https://app.deriv.com/deposit",
    withdrawUrl: "https://app.deriv.com/withdraw",
  },
  {
    id: "headway",
    label: "HEADWAY",
    domain: "hw.online",
    portalUrl: "https://hw.online/login",
    depositUrl: "https://hw.online/deposit",
    withdrawUrl: "https://hw.online/withdraw",
  },
] as const;

export type BrokerId = (typeof BROKERS)[number]["id"];
export type TimeframeId = (typeof TIMEFRAMES)[number]["id"];

export const DEFAULT_BROKER = "pocketoption";

export const AI_AGENTS = [
  "CLAUDE",
  "DEEPSEEK",
  "CHATGPT",
  "CODEX",
  "VLY",
  "CURSOR",
  "DEVIN",
  "GEMINI",
  "GROK",
  "LLAMA",
  "GLM5.3",
  "MIMO2.5",
  "MUSE_SPARK1.2",
  "SOLAR",
  "LESSIE",
  "QWEN",
  "MISTRAL",
  "NEURAL_NETWORK",
] as const;

export type ScanMode = "dissemble" | "ensemble";

/** The dissemble scan is always the default mode for both manual and auto. */
export const DEFAULT_SCAN_MODE: ScanMode = "dissemble";

// Only one tradable pair in v1 (binary option, Gold OTC).
export const TRADE_PAIR = "Gold OTC";

// ──────────────────────────────────────────────────────────────────────────
// Multi-OTC Pair Configuration — dynamic pair_config for each OTC asset.
// Each pair has: base price, volatility profile, payout range by timeframe,
// and recommended timeframes. Gold OTC retains its original config.
// ──────────────────────────────────────────────────────────────────────────
export interface PairConfig {
  id: string;
  label: string;
  /** Typical mid-market price for simulated feed candle generation */
  basePrice: number;
  /** Volatility profile: "low" | "medium" | "medium-high" | "high" | "very-high" */
  volatility: "low" | "medium" | "medium-high" | "high" | "very-high";
  /** Base ATR per timeframe index (0=10s … 5=10m) — scales SL/TP */
  atrByTimeframe: [number, number, number, number, number, number];
  /**
   * Typical retail spread in the pair's price units — the band guard's
   * reference. A normal candle must clear 3x this value before the machine
   * risks a trade. It does not change the payout or the settlement.
   */
  spread: number;
  /** Public market-data symbol the live feed quotes for this pair. */
  feedSymbol: string;
  /** Typical payout % by timeframe index (0=10s … 5=10m) */
  payoutsByTimeframe: [number, number, number, number, number, number];
  /** Recommended timeframes for this pair */
  recommendedTimeframes: string[];
  /** Display color for the pair badge */
  color: string;
}

export const PAIR_CONFIGS: Record<string, PairConfig> = {
  "Gold OTC": {
    id: "Gold OTC",
    label: "Gold OTC",
    basePrice: 2330,
    spread: 0.3,
    feedSymbol: "GC=F",
    volatility: "high",
    atrByTimeframe: [0.5, 1.5, 3, 6, 10, 18],
    payoutsByTimeframe: [80, 82, 84, 86, 88, 90],
    recommendedTimeframes: ["10s", "30s", "1m", "3m", "5m", "10m"],
    color: "#FFD700",
  },
  "EUR/USD OTC": {
    id: "EUR/USD OTC",
    label: "EUR/USD OTC",
    basePrice: 1.0850,
    spread: 0.0001,
    feedSymbol: "EURUSD=X",
    volatility: "medium",
    atrByTimeframe: [0.00005, 0.00015, 0.0003, 0.0006, 0.001, 0.0018],
    payoutsByTimeframe: [82, 84, 86, 88, 90, 92],
    recommendedTimeframes: ["1m", "3m", "5m"],
    color: "#00BFFF",
  },
  "GBP/USD OTC": {
    id: "GBP/USD OTC",
    label: "GBP/USD OTC",
    basePrice: 1.2700,
    spread: 0.0001,
    feedSymbol: "GBPUSD=X",
    volatility: "high",
    atrByTimeframe: [0.00008, 0.00025, 0.0005, 0.001, 0.0016, 0.003],
    payoutsByTimeframe: [80, 82, 84, 87, 89, 90],
    recommendedTimeframes: ["30s", "1m", "3m"],
    color: "#E74C3C",
  },
  "USD/JPY OTC": {
    id: "USD/JPY OTC",
    label: "USD/JPY OTC",
    basePrice: 149.5,
    spread: 0.01,
    feedSymbol: "USDJPY=X",
    volatility: "medium",
    atrByTimeframe: [0.005, 0.015, 0.03, 0.06, 0.1, 0.18],
    payoutsByTimeframe: [78, 80, 82, 85, 87, 88],
    recommendedTimeframes: ["1m", "5m", "10m"],
    color: "#E91E63",
  },
  "AUD/USD OTC": {
    id: "AUD/USD OTC",
    label: "AUD/USD OTC",
    basePrice: 0.6550,
    spread: 0.0001,
    feedSymbol: "AUDUSD=X",
    volatility: "medium-high",
    atrByTimeframe: [0.00004, 0.00012, 0.00025, 0.0005, 0.0008, 0.0015],
    payoutsByTimeframe: [78, 80, 82, 84, 86, 88],
    recommendedTimeframes: ["1m", "3m", "5m"],
    color: "#9B59B6",
  },
  "Bitcoin OTC": {
    id: "Bitcoin OTC",
    label: "Bitcoin OTC",
    basePrice: 64500,
    spread: 10,
    feedSymbol: "BTC-USD",
    volatility: "very-high",
    atrByTimeframe: [15, 50, 100, 200, 350, 600],
    payoutsByTimeframe: [85, 88, 90, 92, 94, 95],
    recommendedTimeframes: ["10s", "30s", "1m"],
    color: "#F7931A",
  },
  "Ether OTC": {
    id: "Ether OTC",
    label: "Ether OTC",
    basePrice: 3450,
    spread: 1.5,
    feedSymbol: "ETH-USD",
    volatility: "very-high",
    atrByTimeframe: [3, 10, 20, 40, 70, 120],
    payoutsByTimeframe: [83, 86, 88, 90, 92, 93],
    recommendedTimeframes: ["30s", "1m", "3m"],
    color: "#627EEA",
  },
  "EUR/GBP OTC": {
    id: "EUR/GBP OTC",
    label: "EUR/GBP OTC",
    basePrice: 0.8540,
    spread: 0.0001,
    feedSymbol: "EURGBP=X",
    volatility: "low",
    atrByTimeframe: [0.00002, 0.00006, 0.00012, 0.00025, 0.0004, 0.0007],
    payoutsByTimeframe: [78, 80, 82, 84, 86, 88],
    recommendedTimeframes: ["3m", "5m", "10m"],
    color: "#1ABC9C",
  },
  "USD/CAD OTC": {
    id: "USD/CAD OTC",
    label: "USD/CAD OTC",
    basePrice: 1.3650,
    spread: 0.00012,
    feedSymbol: "USDCAD=X",
    volatility: "medium",
    atrByTimeframe: [0.00004, 0.00012, 0.00025, 0.0005, 0.0008, 0.0015],
    payoutsByTimeframe: [78, 80, 82, 84, 86, 87],
    recommendedTimeframes: ["1m", "3m", "5m"],
    color: "#E67E22",
  },
  "Silver OTC": {
    id: "Silver OTC",
    label: "Silver OTC",
    basePrice: 28.5,
    spread: 0.02,
    feedSymbol: "SI=F",
    volatility: "high",
    atrByTimeframe: [0.02, 0.06, 0.12, 0.25, 0.4, 0.7],
    payoutsByTimeframe: [80, 82, 84, 87, 89, 90],
    recommendedTimeframes: ["1m", "3m", "5m"],
    color: "#C0C0C0",
  },
};

/** Ordered list for the dropdown — Gold OTC first. */
export const OTC_PAIRS = Object.keys(PAIR_CONFIGS) as string[];

/** Lookup helper — falls back to Gold OTC config if pair is unknown. */
export function getPairConfig(pairId: string): PairConfig {
  return PAIR_CONFIGS[pairId] ?? PAIR_CONFIGS["Gold OTC"];
}

/**
 * Decimals a pair's price needs, taken from its own spread: a 1-pip pair
 * (0.0001) gets 5 decimals, a 1-cent spread gets 3. Both the simulated feed
 * and the live feed round with this, so an FX chart never collapses to cents.
 */
export function priceDecimals(spread: number): number {
  if (!(spread > 0)) return 2;
  return Math.max(2, Math.ceil(-Math.log10(spread)) + 1);
}

export const TIMEFRAMES = [
  { id: "10s", label: "10S", seconds: 10 },
  { id: "30s", label: "30S", seconds: 30 },
  { id: "1m", label: "1M", seconds: 60 },
  { id: "3m", label: "3M", seconds: 180 },
  { id: "5m", label: "5M", seconds: 300 },
  { id: "10m", label: "10M", seconds: 600 },
] as const;

// User-selectable Confidence Consensus Guide — the execution gate for both
// manual (physical clicks) and auto (non-physical clicks) trade modes.
export const CONFIDENCE_GUIDE = [50, 55, 60, 65, 70, 75, 80, 85, 90] as const;
export type ConfidenceGuideLevel = (typeof CONFIDENCE_GUIDE)[number];

/** Snap any number to the nearest level on the confidence guide. */
export function clampToConfidenceGuide(v: number): number {
  let best: number = CONFIDENCE_GUIDE[0];
  for (const g of CONFIDENCE_GUIDE) {
    if (Math.abs(g - v) < Math.abs(best - v)) best = g;
  }
  return best;
}

/** Snap every value in a broker→gate map to the nearest guide level. */
export function clampConfidenceMap(
  map: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = clampToConfidenceGuide(v);
  }
  return out;
}

/**
 * Composite memory key for a (broker, timeframe) context — the per-timeframe
 * guide memory is keyed this way so each broker × timeframe pair keeps its own
 * gate.
 */
export function confidenceContextKey(
  broker: string,
  timeframe: string,
): string {
  return `${broker}:${timeframe}`;
}

/**
 * Effective confidence gate for a (broker, timeframe) context: the explicit
 * per-context memory wins, then the broker's default, then the global default.
 */
export function resolveConfidenceGate(
  broker: string,
  timeframe: string,
  byBroker?: Record<string, number>,
  byTimeframe?: Record<string, number>,
  fallback: number = DEFAULT_SETTINGS.confidenceGate,
): number {
  const ctx = byTimeframe?.[confidenceContextKey(broker, timeframe)];
  if (ctx !== undefined) return clampToConfidenceGuide(ctx);
  const br = byBroker?.[broker];
  if (br !== undefined) return clampToConfidenceGuide(br);
  return clampToConfidenceGuide(fallback);
}

/**
 * How fresh a broker account's real-time balance must be for the LIVE/DEMO
 * feed to trade it. Once a broker account's balance is synchronously
 * connected (syncedAt set), the gate stays open permanently — the overlay
 * heartbeat keeps values current with real-time decimals. Set high enough
 * that the time check never blocks a synced account in practice.
 */
export const SYNC_FRESH_MS = 365 * 24 * 60 * 60 * 1000; // 365 days (permanent once synced)

export const DEFAULT_SETTINGS = {
  pair: TRADE_PAIR,
  timeframe: "30s",
  riskAmount: 10, // USD. Fixed per trade — martingale is completely removed.
  minRiskAmount: 1, // USD
  mode: "auto" as const,
  scanMode: DEFAULT_SCAN_MODE as ScanMode, // dissemble is always the default — alternating between "The ensemble scans" and "The dissemble scans"
  strategy: "AGGRESSIVE",
  threshold: 90, // minimum AI consensus % before a trade may be placed
  confidenceGate: 90, // confidence consensus guide gate (50/70/75/80/85/90) — gates manual + auto executions
  confidenceGuideEnabled: true, // ON/OFF toggle for the confidence consensus guide — OFF bypasses the gate
  feedMode: "simulated", // "simulated" (offline) | "demo" (real gold on matched demo) | "live" (real gold)
  dailyOrderBudgetEnabled: true, // daily order budget toggle — ON (default) enforces the limit, OFF = unlimited orders today
  dailyOrderLimit: 3, // max trade executions/attempts per day (floor 3 when the budget is ON, adjustable to any higher value)
  // Session gate — hold auto-trades outside the enabled sessions (London +
  // New York by default). Persisted so the session report shows the real gate.
  sessionsGateEnabled: false,
  enabledSessions: ["london", "newyork"],
  // News filter — hold auto-trades near high-impact releases (default ON).
  // Persisted so the MARKET SESSION UPDATE shows the real halt state.
  newsFilterEnabled: true,
  minPayout: 80, // payout guard — minimum payout % required to place a trade (MIN_PAYOUT_PCT)
  alertsEnabled: true, // sounds + guard toasts (payout guard chime, win/loss chimes)
  dailyTarget: 0, // USD — pause the bot when today's P&L reaches this (0 = off)
  dailyStop: 0, // USD — pause the bot when today's P&L drops to −this (0 = off)
  playbackSpeed: 1, // analytics pipeline playback speed (0.5 | 1 | 2)
  historyModeFilter: "all" as const, // trade-history filter (all | auto | manual)
  maxDissent: 40, // dissent guard — hold when this % of agent weight opposes the winner
  spikeGuardEnabled: true, // strike-ahead spike guard — hold entries during live volatility spikes
  spikeVolThreshold: 1.4, // live volatility ratio above which the spike guard holds (1.2–2.0)
  boosterEnabled: true, // Win-Rate Booster — adaptive agent weights + realized-band lock + loss-streak breaker
  boosterMinBand: "medium" as const, // minimum NLP band the machine may execute (low 70 / medium 90 / highest 95)
  pullbackEntryEnabled: true, // Pullback entry — 60–300 s entries wait for a 0.5× retrace instead of chasing the trigger close
  quantoraAutoEnabled: false, // Quantora auto-trade — the app's own Rise/Fall engine places the bot's entries when ON
  gainzalgoAutoEnabled: false, // GainzAlgo auto-trade — buy/sell signals from GainzAlgo charts drive entries when ON
  reminderDelayMinutes: 30, // unconfirmed routed-ticket email reminder delay (5–1440 min)
  autoRoute: false, // auto-route every execution to the broker ticket ledger when placed
};

// Snaps a requested playback speed to the closest supported level.
export function clampPlaybackSpeed(v: number): number {
  const speeds = [0.5, 1, 2] as const;
  let best: number = speeds[0];
  for (const s of speeds) {
    if (Math.abs(s - v) < Math.abs(best - v)) best = s;
  }
  return best;
}

/**
 * Clamp a requested scan mode to the two supported values. Anything other
 * than "ensemble" resolves to "dissemble" — the dissemble scan is always the
 * default for both manual and auto trade modes.
 */
export function clampScanMode(v: unknown): ScanMode {
  return v === "ensemble" ? "ensemble" : DEFAULT_SCAN_MODE;
}

/** Clamp a dissent-guard threshold to a sane 5–95% band (default 40). */
export function clampMaxDissent(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_SETTINGS.maxDissent;
  return Math.min(95, Math.max(5, Math.round(v)));
}

/** Clamp the spike-guard volatility threshold to the 1.2–2.0 band (default 1.4). */
export function clampSpikeVolThreshold(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_SETTINGS.spikeVolThreshold;
  return Math.min(2, Math.max(1.2, Math.round(v * 10) / 10));
}

/** Snap every value in a dissent-memory map to the safe band. */
export function clampMaxDissentMap(
  map: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = clampMaxDissent(v);
  }
  return out;
}

// Unconfirmed-route reminder bounds — minutes a routed ticket can sit before
// the cron emails its owner. Per-broker overrides are clamped to this band.
export const REMINDER_DELAY_MIN = 5;
export const REMINDER_DELAY_MAX = 1440; // 24h

/** Clamp a reminder delay to the 5–1440 minute band (default 30). */
export function clampReminderDelay(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_SETTINGS.reminderDelayMinutes;
  return Math.min(REMINDER_DELAY_MAX, Math.max(REMINDER_DELAY_MIN, Math.round(v)));
}

/** Snap every value in a broker→delay map to the safe band. */
export function clampReminderDelayMap(
  map: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = clampReminderDelay(v);
  }
  return out;
}

/**
 * Effective reminder delay for a broker: the broker's override wins, then the
 * global default. Clamped either way — pure, unit-testable in plain Node.
 */
export function resolveReminderDelay(
  broker: string,
  globalMinutes?: number,
  byBroker?: Record<string, number>,
): number {
  const br = byBroker?.[broker];
  if (br !== undefined) return clampReminderDelay(br);
  return clampReminderDelay(
    globalMinutes ?? DEFAULT_SETTINGS.reminderDelayMinutes,
  );
}

/**
 * Effective dissent cap for a (broker, timeframe) context: the explicit
 * per-context memory wins, then the broker's default, then the global default.
 */
export function resolveMaxDissent(
  broker: string,
  timeframe: string,
  byBroker?: Record<string, number>,
  byTimeframe?: Record<string, number>,
  fallback: number = DEFAULT_SETTINGS.maxDissent,
): number {
  const ctx = byTimeframe?.[confidenceContextKey(broker, timeframe)];
  if (ctx !== undefined) return clampMaxDissent(ctx);
  const br = byBroker?.[broker];
  if (br !== undefined) return clampMaxDissent(br);
  return clampMaxDissent(fallback);
}

/** Trade-history filter modes — all trades or a single execution mode. */
export type HistoryModeFilter = "all" | "auto" | "manual";

// Snaps any value to a valid history-mode filter (defaults to "all").
export function clampHistoryModeFilter(v: string): HistoryModeFilter {
  return v === "auto" || v === "manual" ? v : "all";
}

// Daily execution budget bounds. The toggle (dailyOrderBudgetEnabled, default
// ON) is what makes the limit live — when ON the floor is 3 and there is NO
// practical ceiling ("3 to infinity"); when OFF the machine is unlimited.
export const MIN_DAILY_ORDER_LIMIT = 3;
export const MAX_DAILY_ORDER_LIMIT = 1_000_000; // effectively unlimited — no practical cap

export const DEMO_START_BALANCE = 50_000; // per broker demo account
export const LIVE_START_BALANCE = 1_000; // per broker live account

// Payout (return %) typical for OTC binary options.
export const MIN_PAYOUT_PCT = 80;
export const MAX_PAYOUT_PCT = 90;

// How often the live agent brain is allowed to hit the LLM gateway per client.
// Keeps token burn bounded while the market cycles every few seconds.
export const LIVE_BRAIN_REFRESH_MS = 45_000;

// Maximum ledger balance a user may set when matching their broker account.
export const MAX_LEDGER_BALANCE = 10_000_000;

/**
 * Clamp + round a user-entered balance so the ledger stays sane.
 * Binary brokers expose no balance API, so the user matches their real
 * broker balance by hand — this keeps that value within a valid range.
 */
export function normalizeBalance(value: number): number {
  const n = Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
  if (n <= 0) return 0;
  return Math.min(n, MAX_LEDGER_BALANCE);
}

// Demo accelerator: compress the real expiry into a short visible delay so
// the trading loop can be observed. The UI always shows the real expiry.
export function demoSettleDelayMs(expirySeconds: number): number {
  const simulated = expirySeconds * 150; // 150ms per real second
  return Math.min(Math.max(simulated, 6_000), 20_000);
}

// ---------------------------------------------------------------------------
// Auto-trade risk cap — the $1 loss rule
// ---------------------------------------------------------------------------

/**
 * A trade may be executed with any stake amount, but only $1 is ever at
 * risk: when it ends in a LOSS the ledger gives back every dollar above this
 * cap, so the net balance damage is exactly $1 — for BOTH execution modes
 * (automatic non-physical calls AND manual physical clicks). Wins keep their
 * full upside — the payout is still computed on the executed stake.
 */
export const LOSS_RISK_CAP = 1;

/**
 * The amount actually lost when a trade settles as a LOSS: at most
 * LOSS_RISK_CAP ($1), regardless of execution mode and regardless of
 * how high the executed stake is. A stake at or below the cap is unchanged.
 * (`mode` is accepted for call-site compatibility but deliberately ignored —
 * the $1 cap applies to BOTH auto and manual executions.)
 */
export function settledLossAmount(
  amount: number,
  _mode?: "auto" | "manual",
): number {
  void _mode;
  return Math.min(amount, LOSS_RISK_CAP);
}
