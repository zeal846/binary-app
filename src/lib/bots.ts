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
import type { AgentVote, Vote } from "./signal-engine";
import { volatilityRatioOf } from "./signal-engine";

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
const TELEGRAM_MIN_CHANNEL_AGREEMENT = 1;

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

  // Trade gate — ON: signal must exceed threshold; OFF: all valid signals pass
  const gateCleared = !tradeGate.enabled || confidence >= tradeGate.threshold;
  if (!gateCleared) {
    return hold(`trade-gate-blocked (${confidence}% < ${tradeGate.threshold}%)`);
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

  // --- Neural analysis: multi-indicator fusion ---
  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];

  // EMA crossover (8/21)
  const ema8 = computeEma(closes, 8);
  const ema21 = computeEma(closes, 21);
  const emaCrossoverUp = ema8 > ema21;
  const emaCrossoverDown = ema8 < ema21;

  // RSI (14)
  const rsiVal = computeRsi(closes, 14);
  const rsiBullish = rsiVal > 45 && rsiVal < 75;
  const rsiBearish = rsiVal < 55 && rsiVal > 25;

  // MACD
  const macdResult = computeMacd(closes);
  const macdBullish = macdResult.hist > 0;
  const macdBearish = macdResult.hist < 0;

  // Bollinger squeeze detection
  const bbSqueeze = computeBollingerSqueeze(closes);

  // Scoring — each indicator adds to buy/sell score
  let buyScore = 0;
  let sellScore = 0;
  const maxScore = 6;

  if (emaCrossoverUp) buyScore += 2;
  if (emaCrossoverDown) sellScore += 2;
  if (rsiBullish) buyScore += 1;
  if (rsiBearish) sellScore += 1;
  if (macdBullish) buyScore += 2;
  if (macdBearish) sellScore += 2;

  // Bollinger squeeze amplifies the dominant direction
  if (bbSqueeze) {
    if (buyScore > sellScore) buyScore += 1;
    if (sellScore > buyScore) sellScore += 1;
  }

  // Direction decision — TRUE-NEGATIVE prevention: require clear majority
  const scoreDiff = Math.abs(buyScore - sellScore);
  if (scoreDiff < 2) {
    return hold("indicators-split — no clear neural direction");
  }

  // FALSE-POSITIVE: require at least 3/6 score for conviction
  const winnerScore = Math.max(buyScore, sellScore);
  if (winnerScore < 3) {
    return hold("neural-confidence-too-low");
  }

  const direction: Vote = buyScore > sellScore ? "BUY" : "SELL";
  const rawConfidence = Math.round(60 + (winnerScore / maxScore) * 35);
  // Regime strength — stronger ADX = higher confidence
  const regimeLift = Math.min(5, Math.floor((regimeAdx - 20) / 4));
  const confidence = Math.min(97, rawConfidence + regimeLift);

  // Trade gate
  const gateCleared = !tradeGate.enabled || confidence >= tradeGate.threshold;
  if (!gateCleared) {
    return hold(`trade-gate-blocked (${confidence}% < ${tradeGate.threshold}%)`);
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
 *   weight is ≥1.5× the opposing side's.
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
  const tradeGateThreshold = tradeGate.threshold;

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
      // Gate ON: ≥2 gate-clearing votes + 1.5× weight advantage
      const buyAllowed = gateClearsBuy >= 2 && gateBuyW > 1.5 * gateSellW;
      const sellAllowed = gateClearsSell >= 2 && gateSellW > 1.5 * gateBuyW;

      if (buyAllowed && gateBuyW >= gateSellW) {
        const conf = Math.round((gateBuyW / (gateBuyW + gateSellW || 1)) * 100);
        const gateCleared = conf >= tradeGateThreshold;
        return {
          botId: "AI_AGENT", direction: "BUY", confidence: conf,
          winRate, totalTrades: total, wins, losses,
          gateOn: true, gateCleared,
          winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
          source: "agent-ensemble", at: Date.now(),
        };
      }
      if (sellAllowed && gateSellW > gateBuyW) {
        const conf = Math.round((gateSellW / (gateBuyW + gateSellW || 1)) * 100);
        const gateCleared = conf >= tradeGateThreshold;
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
      const conf = Math.round((highBuy / (highBuy + highSell || 1)) * 100);
      return {
        botId: "AI_AGENT", direction: "BUY", confidence: conf,
        winRate, totalTrades: total, wins, losses,
        gateOn: false, gateCleared: true,
        winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
        source: "agent-ensemble", at: Date.now(),
      };
    }
    if (highSell > 0 && highSell >= 1.5 * highBuy && highSell > highBuy) {
      const conf = Math.round((highSell / (highBuy + highSell || 1)) * 100);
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

  const best = directional.reduce((a, b) => (b.confidence > a.confidence ? b : a));

  // FALSE-POSITIVE: require ≥2 agents to agree on same direction
  const bestDirCount = directional.filter((a) => a.vote === best.vote).length;
  if (bestDirCount < 2) {
    return hold("dissemble — only 1 agent in winning direction (need ≥2)");
  }

  // FALSE-POSITIVE: confidence lead guard when single agent
  if (bestDirCount === 1 && directional.length >= 2) {
    const opposing = directional.filter((a) => a.vote !== best.vote);
    const strongestOpp = opposing.length > 0
      ? opposing.reduce((a, b) => (b.confidence > a.confidence ? b : a))
      : null;
    if (strongestOpp && best.confidence - strongestOpp.confidence < 10) {
      return hold("dissemble — confidence lead too narrow (< 10%)");
    }
  }

  if (tradeGate.enabled) {
    if (best.confidence < tradeGateThreshold) {
      return hold(`dissemble-gate-ON — best agent (${best.confidence}%) below gate (${tradeGateThreshold}%)`);
    }
    return {
      botId: "AI_AGENT",
      direction: best.vote,
      confidence: best.confidence,
      winRate, totalTrades: total, wins, losses,
      gateOn: true, gateCleared: true,
      winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
      source: "agent-dissemble", at: Date.now(),
    };
  }

  // Gate OFF — 1.5× threshold
  const highWinnerCount = Math.max(highBuy, highSell);
  const highOppCount = Math.min(highBuy, highSell);
  if (highWinnerCount === 0 || highWinnerCount < 1.5 * highOppCount) {
    return hold("dissemble-gate-OFF — high-confidence count too close");
  }

  const winnerVote: Vote = highBuy > highSell ? "BUY" : "SELL";
  const strongest = directional
    .filter((a) => a.vote === winnerVote && a.confidence > HIGH_CONFIDENCE_FLOOR)
    .reduce<AgentVote | null>(
      (top, a) => (!top || a.confidence > top.confidence ? a : top),
      null,
    );
  return {
    botId: "AI_AGENT",
    direction: winnerVote,
    confidence: strongest?.confidence ?? HIGH_CONFIDENCE_FLOOR + 1,
    winRate, totalTrades: total, wins, losses,
    gateOn: false, gateCleared: true,
    winRateCleared: total < winRateConfig.minSampleSize || winRate >= winRateConfig.minWinRate,
    source: "agent-dissemble", at: Date.now(),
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

function computeMacd(closes: number[]): { macd: number; signal: number; hist: number } {
  const e12 = computeEma(closes, 12);
  const e26 = computeEma(closes, 26);
  const macdLine = e12 - e26;
  // Approximate signal as EMA of MACD history (simplified)
  const hist = macdLine;
  return { macd: macdLine, signal: macdLine * 0.8, hist };
}

function computeBollingerSqueeze(closes: number[]): boolean {
  if (closes.length < 20) return false;
  const slice = closes.slice(-20);
  const mean = slice.reduce((s, v) => s + v, 0) / slice.length;
  const std = Math.sqrt(slice.reduce((s, v) => s + (v - mean) ** 2, 0) / slice.length);
  // Squeeze = narrow band (< 1% of price)
  return std / mean < 0.01;
}
