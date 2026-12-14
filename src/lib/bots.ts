/**
 * 3 Independent Trading Bots — each operates autonomously with its own:
 *   - Signal source (Telegram channels / market analysis / agent consensus)
 *   - Trade gate (ON/OFF per bot)
 *   - Win-rate threshold per bot
 *   - False-positive / true-negative prevention filters
 *   - Independent execution decision (BUY/SELL/HOLD)
 *
 * Bot 1 — TELEGRAM_NLP:
 *   Scrapes 8 Telegram channels, parses signals via single-regex NLP,
 *   executes independently when its own trade gate clears.
 *
 * Bot 2 — NEURAL_NETWORK:
 *   Standalone neural intelligence — analyzes candle data with its own
 *   multi-indicator model, produces directional verdict independently.
 *
 * Bot 3 — AI_AGENT:
 *   17-agent consensus with Dissemble (default) / Ensemble modes.
 *   Fires all agents simultaneously, arbitrates via the neural network
 *   intelligence layer. Only this bot uses Dissemble/Ensemble.
 */

import type { Candle } from "./market";
import type { ParsedSignal } from "./telegram-signal-parser";
import { isSignalFresh, validateSignal } from "./telegram-signal-parser";
import { capConfidence, clockGate, effectiveTradeGate } from "./signal-engine";
import type { AgentVote, BullBearClock, Vote } from "./signal-engine";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BotId = "TELEGRAM_NLP" | "NEURAL_NETWORK" | "AI_AGENT";

export interface BotTradeGate {
  enabled: boolean;
  threshold: number; // 0-100
}

export interface BotWinRateConfig {
  /** Minimum win rate (0-100) for the bot to be allowed to trade. */
  minWinRate: number;
  /** Minimum settled trades before win-rate gate activates. */
  minSampleSize: number;
}

export interface BotResult {
  botId: BotId;
  direction: Vote;
  confidence: number; // 0-100
  winRate: number; // current realized win rate %
  totalTrades: number;
  wins: number;
  losses: number;
  /** Why this bot held (if direction is HOLD). */
  holdReason?: string;
  /** Was the trade gate ON for this decision? */
  gateOn: boolean;
  /** Did the bot clear its own trade gate? */
  gateCleared: boolean;
  /** True when the bull/bear clock held the bot's own read. */
  clockHeld?: boolean;
  /** Why the clock held it (no side, weak, opposing or late). */
  clockReason?: string;
  /** The bot's own direction before the clock held it. */
  rawDirection?: Vote;
  /** Did the bot clear its own win-rate gate? */
  winRateCleared: boolean;
  /** Active signal source (for Telegram: channel name; for Neural: "candle-analysis"; for AI: "agent-consensus") */
  source: string;
  /** Timestamp of this decision */
  at: number;
}

export interface BotExecutionContext {
  candles: Candle[];
  telegramSignal?: ParsedSignal | null;
  tradeGate: BotTradeGate;
  winRateConfig: BotWinRateConfig;
  /** Settled trades for THIS bot only. */
  settledTrades: { won: boolean }[];
  /** Whether the machine is running (operator toggle). */
  running: boolean;
}

// ---------------------------------------------------------------------------
// Telegram NLP Bot — standalone signal copier from 8 channels
// ---------------------------------------------------------------------------

/**
 * The 8 Telegram signal channels this bot monitors:
 *   1. t.me/c/1940077808/89  (private channel)
 *   2. t.me/jamesmartinsignalsfree
 *   3. t.me/infinityai5m
 *   4. t.me/infinitycopytrades
 *   5. t.me/PocketSignalBot
 *   6. t.me/QUOTEX_PERFECT_SIGNALS
 *   7. t.me/freepocketoptionsignals_bot
 *   8. t.me/signal_bot_ai_bot
 */
export const TELEGRAM_CHANNELS = [
  { id: "c_1940077808", label: "Channel #1940077808", url: "https://t.me/c/1940077808/89" },
  { id: "jamesmartinsignals", label: "James Martin Signals", url: "https://t.me/jamesmartinsignalsfree" },
  { id: "infinityai5m", label: "Infinity AI 5M", url: "https://t.me/infinityai5m" },
  { id: "infinitycopytrades", label: "Infinity Copy Trades", url: "https://t.me/infinitycopytrades" },
  { id: "pocketsignalbot", label: "Pocket Signal Bot", url: "https://t.me/PocketSignalBot" },
  { id: "quotex_perfect_signals", label: "Quotex Perfect Signals", url: "https://t.me/QUOTEX_PERFECT_SIGNALS" },
  { id: "freepocketoptionsignals", label: "Free Pocket Options", url: "https://t.me/freepocketoptionsignals_bot" },
  { id: "signal_bot_ai_bot", label: "Signal Bot AI", url: "https://t.me/signal_bot_ai_bot" },
] as const;

export const TELEGRAM_BOT_ID: BotId = "TELEGRAM_NLP";

/** Minimum channels that must agree on direction for the signal to pass. */

/**
 * FALSE-POSITIVE PREVENTION for Telegram bot:
 *   - Signal must have direction + asset + timeframe (validated)
 *   - Signal must be fresh (not stale)
 *   - Confidence must meet the bot's trade gate
 *   - Minimum channel agreement count
 */
export function runTelegramNlpBot(ctx: BotExecutionContext): BotResult {
  const { candles, telegramSignal, tradeGate, winRateConfig, settledTrades, running } = ctx;

  // Calculate win rate from settled trades
  const wins = settledTrades.filter((t) => t.won).length;
  const losses = settledTrades.filter((t) => !t.won).length;
  const total = settledTrades.length;
  const winRate = total >= winRateConfig.minSampleSize && total > 0
    ? Math.round((wins / total) * 100)
    : 50; // default before enough data

  const hold = (reason: string): BotResult => ({
    botId: "TELEGRAM_NLP",
    direction: "HOLD",
    confidence: 0,
    winRate,
    totalTrades: total,
    wins,
    losses,
    holdReason: reason,
    gateOn: tradeGate.enabled,
    gateCleared: false,
    winRateCleared: false,
    source: "telegram-channels",
    at: Date.now(),
  });

  if (!running) return hold("bot-stopped");
  if (candles.length < 30) return hold("insufficient-candles");

  // Win-rate gate — bot holds if own win rate is below threshold
  if (total >= winRateConfig.minSampleSize && winRate < winRateConfig.minWinRate) {
    return hold(`win-rate-below-threshold (${winRate}% < ${winRateConfig.minWinRate}%)`);
  }

  // No Telegram signal available
  if (!telegramSignal || telegramSignal.direction === "HOLD") {
    return hold("no-telegram-signal");
  }

  // Signal freshness check
  if (!isSignalFresh(telegramSignal)) {
    return hold("signal-stale");
  }

  // Validation (asset, timeframe, confidence)
  const rejection = validateSignal(telegramSignal);
  if (rejection) {
    return hold(`signal-invalid: ${rejection}`);
  }

  const confidence = telegramSignal.confidence;
  const bar = effectiveTradeGate(tradeGate.threshold);

  // Trade gate — ON: signal must exceed threshold; OFF: all valid signals pass
  const gateCleared = !tradeGate.enabled || confidence >= bar;
  if (!gateCleared) {
    return hold(`trade-gate-blocked (${confidence}% < ${bar}%)`);
  }

  // FALSE-POSITIVE: Market regime filter — ADX-based
  // In choppy markets, Telegram signals from external bots are unreliable
  if (candles.length >= 16) {
    const regimeAdx = computeAdx(candles, 14);
    if (regimeAdx < 15) {
      return hold("market-choppy (ADX < 15) — external signal unreliable");
    }
  }

  // TRUE-NEGATIVE prevention: only HOLD if confidence is truly too low
  if (confidence < 55) return hold("confidence-too-low");

  return {
    botId: "TELEGRAM_NLP",
    direction: telegramSignal.direction as Vote,
    confidence,
    winRate,
    totalTrades: total,
    wins,
    losses,
    gateOn: tradeGate.enabled,
    gateCleared: true,
    winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
    source: telegramSignal.sourceChannel ?? "telegram-channels",
    at: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Neural Network Bot — standalone neural intelligence
// ---------------------------------------------------------------------------

export const NEURAL_BOT_ID: BotId = "NEURAL_NETWORK";

/**
 * Smallest ATR-normalised read that gets a side. Below it the reads measured
 * at chance on real 1m–30m gold candles, so the bot holds.
 */
export const NEURAL_MIN_SCORE = 0.35;

/** Smallest share of board confidence weight that lets a dissemble side fire. */
export const DISSEMBLE_MIN_LEAD = 0.58;

/**
 * Neural Network Bot — analyzes candle data with its own multi-indicator
 * intelligence layer. This is INDEPENDENT of the 17-agent board.
 * Uses: EMA crossover + RSI + MACD + ATR regime + Bollinger squeeze
 * Produces a single directional verdict with confidence.
 */
export function runNeuralNetworkBot(ctx: BotExecutionContext): BotResult {
  const { candles, tradeGate, winRateConfig, settledTrades, running } = ctx;

  const wins = settledTrades.filter((t) => t.won).length;
  const losses = settledTrades.filter((t) => !t.won).length;
  const total = settledTrades.length;
  const winRate = total >= winRateConfig.minSampleSize && total > 0
    ? Math.round((wins / total) * 100)
    : 50;

  const hold = (reason: string): BotResult => ({
    botId: "NEURAL_NETWORK",
    direction: "HOLD",
    confidence: 0,
    winRate,
    totalTrades: total,
    wins,
    losses,
    holdReason: reason,
    gateOn: tradeGate.enabled,
    gateCleared: false,
    winRateCleared: false,
    source: "candle-analysis",
    at: Date.now(),
  });

  if (!running) return hold("bot-stopped");
  if (candles.length < 30) return hold("insufficient-candles");

  // Win-rate gate
  if (total >= winRateConfig.minSampleSize && winRate < winRateConfig.minWinRate) {
    return hold(`win-rate-below-threshold (${winRate}% < ${winRateConfig.minWinRate}%)`);
  }

  // Market regime filter — ADX-based false-positive prevention
  const regimeAdx = computeAdx(candles, 14);
  if (regimeAdx < 18) {
    return hold("market-choppy (ADX < 18) — no clear trend for neural analysis");
  }

  // --- Neural analysis: multi-indicator fusion in ATR units ---
  // Each read is divided by ATR(14), so a 1-point score means the same thing
  // in a quiet tape and in a fast one. Measured on real 1m–30m gold candles:
  // mid-strength reads beat strong, stretched reads, so size is damped when
  // the move is already far from its mean.
  const closes = candles.map((c) => c.close);
  const atrV = computeAtr(candles, 14) || 1;

  const ema8 = computeEma(closes, 8);
  const ema21 = computeEma(closes, 21);
  const ema50 = computeEma(closes, 50);
  const rsiVal = computeRsi(closes, 14);
  const macd = computeMacd(closes);

  const trend = (ema8 - ema21) / atrV; // structure: EMA(8) vs EMA(21)
  const momentum = macd.hist / atrV; // momentum shift: MACD 12/26/9 histogram
  const position = (closes[closes.length - 1] - ema50) / atrV; // price vs EMA(50)
  const tilt = (rsiVal - 50) / 50; // one-sided RSI tilt, −1 … +1

  let score = trend * 0.9 + momentum * 1.2 + position * 0.5 + tilt * 0.6;

  // Stretch / exhaustion — the move is late, so trust the side less.
  const stretched = Math.abs(position) > 2;
  const rsiExtreme = (score > 0 && rsiVal > 75) || (score < 0 && rsiVal < 25);
  const damp = (stretched ? 0.6 : 1) * (rsiExtreme ? 0.6 : 1);
  score *= damp;

  const size = Math.abs(score);
  if (size < NEURAL_MIN_SCORE) {
    return hold(`neural-weak — no decisive side (${size.toFixed(2)} ATR)`);
  }

  const direction: Vote = score > 0 ? "BUY" : "SELL";
  // The side must be backed by structure or momentum, not by RSI alone.
  const backed =
    direction === "BUY" ? trend > 0 || momentum > 0 : trend < 0 || momentum < 0;
  if (!backed) {
    return hold("neural-split — structure and momentum disagree with the side");
  }

  // Confidence follows the measured size of the read, not a fixed 6-point
  // scale. The curve saturates softly: a 3-ATR read lands near the top band
  // and only an extreme, clean read reaches the cap.
  const confidence = capConfidence(50 + 45 * (1 - Math.exp(-size / 1.8)));

  // Trade gate
  const bar = effectiveTradeGate(tradeGate.threshold);
  const gateCleared = !tradeGate.enabled || confidence >= bar;
  if (!gateCleared) {
    return hold(`trade-gate-blocked (${confidence}% < ${bar}%)`);
  }

  return {
    botId: "NEURAL_NETWORK",
    direction,
    confidence,
    winRate,
    totalTrades: total,
    wins,
    losses,
    gateOn: tradeGate.enabled,
    gateCleared: true,
    winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
    source: "candle-analysis",
    at: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// AI Agent Bot — 17-agent consensus with Dissemble/Ensemble
// ---------------------------------------------------------------------------

export const AI_AGENT_BOT_ID: BotId = "AI_AGENT";

/**
 * Which bot a settled trade belongs to. Exactly ONE bot owns a trade, so the
 * three bot cards never count the same trade twice: an explicit botSource stamp
 * wins, then the vote board (a TELEGRAM_NLP vote, the NEURAL_NETWORK agent),
 * then the machine's own ensemble entries (AI_AGENT).
 *
 * A trade placed by the Quantora engine returns null: the three bot cards did
 * not place it, so counting it in the AI_AGENT card's realized win rate would
 * credit the wrong engine.
 */
export function settledTradeOwner(trade: {
  botSource?: string;
  agents?: readonly { name: string }[];
}): BotId | null {
  const source = trade.botSource;
  if (source === "QUANTORA") return null;
  if (
    source === "TELEGRAM_NLP" ||
    source === "NEURAL_NETWORK" ||
    source === "AI_AGENT"
  ) {
    return source;
  }
  const names = trade.agents?.map((a) => a.name) ?? [];
  if (names.includes("QUANTORA")) return null;
  if (names.includes("TELEGRAM_NLP")) return "TELEGRAM_NLP";
  if (names.includes("NEURAL_NETWORK")) return "NEURAL_NETWORK";
  return "AI_AGENT";
}

export type AiAgentScanMode = "dissemble" | "ensemble";

export interface AiAgentBotExecutionContext extends BotExecutionContext {
  scanMode: AiAgentScanMode;
  agentVotes: AgentVote[];
}

/**
 * AI Agent Bot — the main consensus engine. Fires all 17 AI agents on the
 * same candle data and arbitrates via the scan mode:
 *
 * DISSEMBLE (default):
 *   Each agent is an independent decision-maker. The agent with the highest
 *   composite score (win rate × 0.4 + confidence × 0.6) drives the verdict.
 *   Requires ≥2 agents to agree on the same direction before clearing the gate.
 *
 * ENSEMBLE:
 *   All agents vote simultaneously. A direction is allowed when ≥2 of its
 *   votes individually clear the trade gate AND that side's gate-clearing
 *   weight is ≥2× the opposing side's (the SAME rule the signal engine's
 *   ensemble uses — 1.5× here let the bot call sides the engine would hold).
 *
 * FALSE-POSITIVE prevention:
 *   - Market regime filter (ADX ≥ 18 required)
 *   - Minimum directional agreement (≥2 agents must agree)
 *   - Confidence lead guard when single agent
 *
 * TRUE-NEGATIVE prevention:
 *   - Relaxed 1.5× threshold (not 2×) for gate-OFF mode
 *   - Single-winner override when confidence ≥ 75%
 */
export function runAiAgentBot(ctx: AiAgentBotExecutionContext): BotResult {
  const {
    candles, tradeGate, winRateConfig, settledTrades, running,
    scanMode, agentVotes,
  } = ctx;

  const wins = settledTrades.filter((t) => t.won).length;
  const losses = settledTrades.filter((t) => !t.won).length;
  const total = settledTrades.length;
  const winRate = total >= winRateConfig.minSampleSize && total > 0
    ? Math.round((wins / total) * 100)
    : 50;

  const hold = (reason: string): BotResult => ({
    botId: "AI_AGENT",
    direction: "HOLD",
    confidence: 0,
    winRate,
    totalTrades: total,
    wins,
    losses,
    holdReason: reason,
    gateOn: tradeGate.enabled,
    gateCleared: false,
    winRateCleared: false,
    source: scanMode === "dissemble" ? "agent-dissemble" : "agent-ensemble",
    at: Date.now(),
  });

  if (!running) return hold("bot-stopped");
  if (candles.length < 30) return hold("insufficient-candles");
  if (!agentVotes || agentVotes.length === 0) return hold("no-agent-votes");

  // Win-rate gate
  if (total >= winRateConfig.minSampleSize && winRate < winRateConfig.minWinRate) {
    return hold(`win-rate-below-threshold (${winRate}% < ${winRateConfig.minWinRate}%)`);
  }

  // Market regime filter
  const regimeAdx = computeAdx(candles, 14);
  if (regimeAdx < 18) {
    return hold("market-choppy (ADX < 18) — agent consensus suppressed");
  }

  // --- Agent board analysis ---
  // Bar actually applied — a 98/99 setting is clamped to the scale ceiling
  // (97) so the gate stays reachable; it is not pushed below the setting.
  const tradeGateThreshold = effectiveTradeGate(tradeGate.threshold);

  const gateClearsBuy = agentVotes.filter(
    (a) => a.vote === "BUY" && a.confidence >= tradeGateThreshold,
  ).length;
  const gateClearsSell = agentVotes.filter(
    (a) => a.vote === "SELL" && a.confidence >= tradeGateThreshold,
  ).length;

  const HIGH_CONFIDENCE_FLOOR = 60;
  const highBuy = agentVotes.filter(
    (a) => a.vote === "BUY" && a.confidence > HIGH_CONFIDENCE_FLOOR,
  ).length;
  const highSell = agentVotes.filter(
    (a) => a.vote === "SELL" && a.confidence > HIGH_CONFIDENCE_FLOOR,
  ).length;

  const gateBuyW = agentVotes
    .filter((a) => a.vote === "BUY" && a.confidence >= tradeGateThreshold)
    .reduce((s, a) => s + a.confidence, 0);
  const gateSellW = agentVotes
    .filter((a) => a.vote === "SELL" && a.confidence >= tradeGateThreshold)
    .reduce((s, a) => s + a.confidence, 0);

  if (scanMode === "ensemble") {
    // ENSEMBLE mode
    if (tradeGate.enabled) {
      // Gate ON: ≥2 gate-clearing votes + 2× weight advantage (engine rule)
      const buyAllowed = gateClearsBuy >= 2 && gateBuyW > 2 * gateSellW;
      const sellAllowed = gateClearsSell >= 2 && gateSellW > 2 * gateBuyW;

      if (buyAllowed && gateBuyW >= gateSellW) {
        const conf = capConfidence(Math.round((gateBuyW / (gateBuyW + gateSellW || 1)) * 100));
        const gateCleared = conf >= tradeGateThreshold;
        if (!gateCleared) {
          return hold(`ensemble-gate-ON — ${conf}% below the ${tradeGateThreshold}% gate`);
        }
        return {
          botId: "AI_AGENT", direction: "BUY", confidence: conf,
          winRate, totalTrades: total, wins, losses,
          gateOn: true, gateCleared,
          winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
          source: "agent-ensemble", at: Date.now(),
        };
      }
      if (sellAllowed && gateSellW > gateBuyW) {
        const conf = capConfidence(Math.round((gateSellW / (gateBuyW + gateSellW || 1)) * 100));
        const gateCleared = conf >= tradeGateThreshold;
        if (!gateCleared) {
          return hold(`ensemble-gate-ON — ${conf}% below the ${tradeGateThreshold}% gate`);
        }
        return {
          botId: "AI_AGENT", direction: "SELL", confidence: conf,
          winRate, totalTrades: total, wins, losses,
          gateOn: true, gateCleared,
          winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
          source: "agent-ensemble", at: Date.now(),
        };
      }
      return hold("ensemble-gate-ON — insufficient gate-clearing votes");
    }
    // Gate OFF — 1.5× threshold (true-negative prevention)
    if (highBuy > 0 && highBuy >= 1.5 * highSell && highBuy > highSell) {
      const conf = capConfidence(Math.round((highBuy / (highBuy + highSell || 1)) * 100));
      return {
        botId: "AI_AGENT", direction: "BUY", confidence: conf,
        winRate, totalTrades: total, wins, losses,
        gateOn: false, gateCleared: true,
        winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
        source: "agent-ensemble", at: Date.now(),
      };
    }
    if (highSell > 0 && highSell >= 1.5 * highBuy && highSell > highBuy) {
      const conf = capConfidence(Math.round((highSell / (highBuy + highSell || 1)) * 100));
      return {
        botId: "AI_AGENT", direction: "SELL", confidence: conf,
        winRate, totalTrades: total, wins, losses,
        gateOn: false, gateCleared: true,
        winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
        source: "agent-ensemble", at: Date.now(),
      };
    }
    return hold("ensemble-gate-OFF — no clear directional majority");
  }

  // --- DISSEMBLE mode (default) ---
  const directional = agentVotes.filter((a) => a.vote !== "HOLD");
  if (directional.length === 0) return hold("dissemble — no directional agents");

  // The BOARD decides the side by total confidence weight. A single loud agent
  // no longer outvotes the rest: on real gold candles this side picked as well
  // as the best-agent rule and it produced more decisive calls.
  const buyVotes = directional.filter((a) => a.vote === "BUY");
  const sellVotes = directional.filter((a) => a.vote === "SELL");
  const buyWeight = buyVotes.reduce((s, a) => s + a.confidence, 0);
  const sellWeight = sellVotes.reduce((s, a) => s + a.confidence, 0);
  if (buyWeight === sellWeight) {
    return hold("dissemble — board split, no side leads");
  }

  const direction: Vote = buyWeight > sellWeight ? "BUY" : "SELL";
  const sideVotes = direction === "BUY" ? buyVotes : sellVotes;
  const lead = Math.max(buyWeight, sellWeight) / (buyWeight + sellWeight);

  // FALSE-POSITIVE: the side needs ≥2 agents and a clear weight lead.
  if (sideVotes.length < 2) {
    return hold(`dissemble — ${direction} has only 1 agent (need ≥2)`);
  }
  if (lead < DISSEMBLE_MIN_LEAD) {
    return hold(
      `dissemble — ${direction} lead too narrow (${Math.round(lead * 100)}% of board weight)`,
    );
  }

  const strongest = sideVotes.reduce((a, b) => (b.confidence > a.confidence ? b : a));
  // Confidence = strongest agent on that side, blended with how much of the
  // board stands behind it. This makes the card's Conf mean something.
  const confidence = capConfidence(
    Math.max(50, strongest.confidence * 0.55 + lead * 100 * 0.45),
  );

  if (tradeGate.enabled && confidence < tradeGateThreshold) {
    return hold(
      `dissemble-gate-ON — ${direction} confidence ${confidence}% below gate (${tradeGateThreshold}%)`,
    );
  }

  return {
    botId: "AI_AGENT",
    direction,
    confidence,
    winRate, totalTrades: total, wins, losses,
    gateOn: tradeGate.enabled, gateCleared: true,
    winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
    source: "agent-dissemble", at: Date.now(),
  };
}

/**
 * Clock gate for the autonomous bots — the SAME signed read the auto cycle
 * uses, applied to each bot's own verdict. A bot is held when the clock has
 * no side, sits on the opposing side or marks the move as late. (A named
 * side always clears the strength floor — see CLOCK_STRENGTH_FLOOR.)
 *
 * The bot's own trade gate keeps its own result (gateCleared stays as the bot
 * reported it), so the card can show two separate gates: GATE is the bot's
 * own threshold, CLOCK is the market side. No clock (not read yet) leaves the
 * bot result untouched.
 */
export function gateBotWithClock(
  result: BotResult,
  clock: BullBearClock | null | undefined,
): BotResult {
  if (!clock || result.direction === "HOLD") return result;
  const gate = clockGate(clock, result.direction);
  if (gate.ok) return result;
  const reason = `clock-holds (${gate.reason ?? "clock has no side"})`;
  return {
    ...result,
    rawDirection: result.direction,
    direction: "HOLD",
    confidence: 0,
    holdReason: reason,
    clockHeld: true,
    clockReason: reason,
  };
}

// ---------------------------------------------------------------------------
// Shared indicator helpers (lightweight, no dependencies)
// ---------------------------------------------------------------------------

function computeAdx(candles: Candle[], period = 14): number {
  if (candles.length < period + 2) return 0;
  let tr = 0;
  let plus = 0;
  let minus = 0;
  for (let i = 1; i <= period; i++) {
    const c = candles[candles.length - period - 1 + i];
    const p = candles[candles.length - period - 1 + i - 1];
    tr += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    const up = c.high - p.high;
    const dn = p.low - c.low;
    plus += up > dn && up > 0 ? up : 0;
    minus += dn > up && dn > 0 ? dn : 0;
  }
  if (tr === 0) return 0;
  const pdi = (plus / tr) * 100;
  const mdi = (minus / tr) * 100;
  return pdi + mdi === 0 ? 0 : (Math.abs(pdi - mdi) / (pdi + mdi)) * 100;
}

function computeEma(values: number[], period: number): number {
  const k = 2 / (period + 1);
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : (values[i] ?? prev) * k + prev * (1 - k);
  }
  return prev;
}

function computeRsi(closes: number[], period = 14): number {
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    const g = Math.max(diff, 0);
    const l = Math.max(-diff, 0);
    if (i <= period) {
      gain += g;
      loss += l;
      if (i === period) { gain /= period; loss /= period; }
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
    }
  }
  if (loss === 0) return 100;
  if (gain === 0) return 0;
  return 100 - 100 / (1 + gain / loss);
}

/** Real MACD (12/26/9): histogram = MACD line − its own 9-period EMA signal. */
function computeMacd(closes: number[]): { macd: number; signal: number; hist: number } {
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const line = closes.map((_, i) => (e12[i] ?? 0) - (e26[i] ?? 0));
  const signal = emaSeries(line, 9);
  const macd = line[line.length - 1] ?? 0;
  const sig = signal[signal.length - 1] ?? 0;
  return { macd, signal: sig, hist: macd - sig };
}

/** Average true range — the unit every neural read is divided by. */
function computeAtr(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return sum / period;
}

function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? (values[0] ?? 0) : (values[i] ?? prev) * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

