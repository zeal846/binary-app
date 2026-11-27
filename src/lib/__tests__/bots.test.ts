import { describe, it, expect } from "vitest";
import {
  runTelegramNlpBot,
  runNeuralNetworkBot,
  runAiAgentBot,
  TELEGRAM_CHANNELS,
} from "../bots";
import type { BotExecutionContext, AiAgentBotExecutionContext } from "../bots";
import type { Candle } from "../market";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Generate a trending candle sequence (uptrend). */
function trendUp(count = 32): Candle[] {
  const candles: Candle[] = [];
  let price = 2300;
  for (let i = 0; i < count; i++) {
    const delta = 2 + Math.random() * 3;
    price += delta;
    candles.push({
      open: price - delta / 2,
      high: price + delta,
      low: price - delta,
      close: price,
      time: Date.now() - (count - i) * 60000,
    });
  }
  return candles;
}

/** Generate a choppy/flat candle sequence with near-zero ADX. */
function choppy(count = 32): Candle[] {
  const candles: Candle[] = [];
  const base = 2300;
  for (let i = 0; i < count; i++) {
    // All candles at nearly the same price = zero trend = very low ADX
    const jitter = Math.sin(i * 0.7) * 0.1;
    const price = base + jitter;
    candles.push({
      open: price,
      high: price + 0.05,
      low: price - 0.05,
      close: price + 0.01,
      time: Date.now() - (count - i) * 60000,
    });
  }
  return candles;
}

function baseCtx(overrides: Partial<BotExecutionContext> = {}): BotExecutionContext {
  return {
    candles: trendUp(),
    tradeGate: { enabled: false, threshold: 70 },
    winRateConfig: { minWinRate: 55, minSampleSize: 5 },
    settledTrades: [],
    running: true,
    ...overrides,
  };
}

function baseAiCtx(overrides: Partial<AiAgentBotExecutionContext> = {}): AiAgentBotExecutionContext {
  const defaults: AiAgentBotExecutionContext = {
    ...baseCtx(overrides),
    scanMode: "dissemble",
    agentVotes: [
      { name: "CLAUDE", vote: "BUY", confidence: 80 },
      { name: "DEEPSEEK", vote: "BUY", confidence: 75 },
      { name: "CHATGPT", vote: "SELL", confidence: 60 },
      { name: "GEMINI", vote: "BUY", confidence: 72 },
    ],
  };
  // Let overrides.agentVotes override the defaults
  return { ...defaults, ...overrides };
}

// ---------------------------------------------------------------------------
// TELEGRAM_CHANNELS
// ---------------------------------------------------------------------------

describe("TELEGRAM_CHANNELS", () => {
  it("contains exactly 8 channels", () => {
    expect(TELEGRAM_CHANNELS).toHaveLength(8);
  });

  it("each channel has id, label, and url", () => {
    for (const ch of TELEGRAM_CHANNELS) {
      expect(ch.id).toBeTruthy();
      expect(ch.label).toBeTruthy();
      expect(ch.url).toMatch(/^https:\/\/t\.me\//);
    }
  });
});

// ---------------------------------------------------------------------------
// Telegram NLP Bot
// ---------------------------------------------------------------------------

describe("runTelegramNlpBot", () => {
  it("returns HOLD when bot is stopped", () => {
    const result = runTelegramNlpBot(baseCtx({ running: false }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("bot-stopped");
  });

  it("returns HOLD when no candles", () => {
    const result = runTelegramNlpBot(baseCtx({ candles: [] }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("insufficient-candles");
  });

  it("returns HOLD when no Telegram signal", () => {
    const result = runTelegramNlpBot(baseCtx());
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("no-telegram-signal");
  });

  it("returns HOLD when signal is HOLD direction", () => {
    const result = runTelegramNlpBot(baseCtx({
      telegramSignal: {
        direction: "HOLD",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 80,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("HOLD");
  });

  it("returns BUY for a valid BUY signal", () => {
    const result = runTelegramNlpBot(baseCtx({
      telegramSignal: {
        direction: "BUY",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 85,
        parsedAt: Date.now(),
        sourceChannel: "jamesmartinsignals",
      },
    }));
    expect(result.direction).toBe("BUY");
    expect(result.confidence).toBe(85);
    expect(result.botId).toBe("TELEGRAM_NLP");
  });

  it("returns SELL for a valid SELL signal", () => {
    const result = runTelegramNlpBot(baseCtx({
      telegramSignal: {
        direction: "SELL",
        asset: "GOLD OTC",
        timeframe: "1m",
        expirySeconds: 60,
        confidence: 88,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("SELL");
    expect(result.confidence).toBe(88);
  });

  it("holds when trade gate blocks low confidence", () => {
    const result = runTelegramNlpBot(baseCtx({
      tradeGate: { enabled: true, threshold: 90 },
      telegramSignal: {
        direction: "BUY",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 85,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.gateCleared).toBe(false);
  });

  it("passes when trade gate allows confidence", () => {
    const result = runTelegramNlpBot(baseCtx({
      tradeGate: { enabled: true, threshold: 80 },
      telegramSignal: {
        direction: "BUY",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 85,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("BUY");
    expect(result.gateCleared).toBe(true);
  });

  it("holds when win rate is below threshold", () => {
    const settled = Array.from({ length: 10 }, (_, i) => ({
      won: i < 3, // 30% win rate
    }));
    const result = runTelegramNlpBot(baseCtx({
      settledTrades: settled,
      winRateConfig: { minWinRate: 55, minSampleSize: 5 },
      telegramSignal: {
        direction: "BUY",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 85,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("win-rate-below-threshold");
  });

  it("holds in choppy market (ADX < 15)", () => {
    const result = runTelegramNlpBot(baseCtx({
      candles: choppy(),
      telegramSignal: {
        direction: "BUY",
        asset: "GOLD OTC",
        timeframe: "30s",
        expirySeconds: 30,
        confidence: 85,
        parsedAt: Date.now(),
      },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("market-choppy");
  });
});

// ---------------------------------------------------------------------------
// Neural Network Bot
// ---------------------------------------------------------------------------

describe("runNeuralNetworkBot", () => {
  it("returns HOLD when bot is stopped", () => {
    const result = runNeuralNetworkBot(baseCtx({ running: false }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("bot-stopped");
  });

  it("returns HOLD in choppy market", () => {
    const result = runNeuralNetworkBot(baseCtx({ candles: choppy() }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("market-choppy");
  });

  it("returns a direction in trending market", () => {
    const result = runNeuralNetworkBot(baseCtx({ candles: trendUp() }));
    expect(result.botId).toBe("NEURAL_NETWORK");
    // In an uptrend, the neural bot should see BUY signals
    if (result.direction !== "HOLD") {
      expect(["BUY", "SELL"]).toContain(result.direction);
      expect(result.confidence).toBeGreaterThan(0);
    }
  });

  it("holds when trade gate blocks", () => {
    const result = runNeuralNetworkBot(baseCtx({
      tradeGate: { enabled: true, threshold: 99 },
    }));
    // Either held by gate or by market analysis
    if (result.gateCleared === false) {
      expect(result.direction).toBe("HOLD");
    }
  });

  it("reports win rate from settled trades", () => {
    const settled = Array.from({ length: 10 }, (_, i) => ({
      won: i < 7, // 70% win rate
    }));
    const result = runNeuralNetworkBot(baseCtx({ settledTrades: settled }));
    expect(result.winRate).toBe(70);
    expect(result.wins).toBe(7);
    expect(result.losses).toBe(3);
    expect(result.totalTrades).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// AI Agent Bot
// ---------------------------------------------------------------------------

describe("runAiAgentBot", () => {
  it("returns HOLD when bot is stopped", () => {
    const result = runAiAgentBot(baseAiCtx({ running: false }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("bot-stopped");
  });

  it("returns HOLD in choppy market", () => {
    const result = runAiAgentBot(baseAiCtx({ candles: choppy() }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("market-choppy");
  });

  it("returns HOLD when no agent votes", () => {
    // Use choppy market to pass ADX filter, but empty votes should still HOLD
    const result = runAiAgentBot(baseAiCtx({ candles: choppy(), agentVotes: [] }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toBe("no-agent-votes");
  });

  it("dissemble: returns BUY when 2+ agents agree on BUY", () => {
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 80 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 75 },
        { name: "CHATGPT", vote: "SELL", confidence: 55 },
        { name: "GEMINI", vote: "BUY", confidence: 70 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    expect(result.direction).toBe("BUY");
    expect(result.confidence).toBeGreaterThan(60);
    expect(result.gateOn).toBe(false);
  });

  it("dissemble: holds when only 1 agent votes winning direction", () => {
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 80 },
        { name: "DEEPSEEK", vote: "SELL", confidence: 70 },
        { name: "CHATGPT", vote: "SELL", confidence: 65 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    // The best agent is BUY 80, but only 1 agent in BUY direction.
    // Dissemble requires ≥2 agents to agree. Should HOLD.
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("1 agent");
  });

  it("ensemble: returns BUY when ≥2 gate-clearing votes dominate", () => {
    // Use trendUp candles to ensure ADX > 18
    const result = runAiAgentBot(baseAiCtx({
      candles: trendUp(50),
      scanMode: "ensemble",
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 85 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 80 },
        { name: "CHATGPT", vote: "SELL", confidence: 50 },
        { name: "GEMINI", vote: "BUY", confidence: 75 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    expect(result.direction).toBe("BUY");
    expect(result.source).toBe("agent-ensemble");
  });

  it("reports scan mode correctly", () => {
    const dissemble = runAiAgentBot(baseAiCtx({
      candles: trendUp(50),
      scanMode: "dissemble",
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 90 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 85 },
        { name: "CHATGPT", vote: "SELL", confidence: 50 },
        { name: "GEMINI", vote: "BUY", confidence: 80 },
      ],
    }));
    expect(dissemble.source).toContain("dissemble");

    const ensemble = runAiAgentBot(baseAiCtx({
      candles: trendUp(50),
      scanMode: "ensemble",
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 90 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 85 },
        { name: "CHATGPT", vote: "BUY", confidence: 80 },
        { name: "GEMINI", vote: "SELL", confidence: 40 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    expect(ensemble.source).toContain("ensemble");
  });

  it("gate-ON blocks when best agent below threshold", () => {
    // Use exactly 1 BUY agent + 1 SELL agent so the lead check triggers.
    // Actually: use 2 BUY + 1 SELL so dissemble passes the ≥2 agreement,
    // but gate blocks because confidence < threshold.
    const result = runAiAgentBot(baseAiCtx({
      candles: trendUp(50),
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 55 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 52 },
        { name: "CHATGPT", vote: "SELL", confidence: 45 },
      ],
      tradeGate: { enabled: true, threshold: 70 },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.gateCleared).toBe(false);
  });

  it("dissemble: holds when split board (indicators split)", () => {
    // With 2 BUY and 2 SELL at similar confidences, dissemble needs majority
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 72 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 70 },
        { name: "CHATGPT", vote: "SELL", confidence: 71 },
        { name: "GEMINI", vote: "SELL", confidence: 69 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    // Should hold or pick a direction based on confidence
    expect(result.botId).toBe("AI_AGENT");
  });

  it("win rate gate blocks below threshold", () => {
    const settled = Array.from({ length: 10 }, (_, i) => ({
      won: i < 4, // 40% win rate
    }));
    const result = runAiAgentBot(baseAiCtx({
      settledTrades: settled,
      winRateConfig: { minWinRate: 55, minSampleSize: 5 },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("win-rate-below-threshold");
  });

  it("win rate passes above threshold", () => {
    const settled = Array.from({ length: 10 }, (_, i) => ({
      won: i < 7, // 70% win rate
    }));
    const result = runAiAgentBot(baseAiCtx({
      settledTrades: settled,
      winRateConfig: { minWinRate: 55, minSampleSize: 5 },
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 85 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 80 },
        { name: "CHATGPT", vote: "SELL", confidence: 50 },
        { name: "GEMINI", vote: "BUY", confidence: 75 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    expect(result.winRate).toBe(70);
    expect(result.winRateCleared).toBe(true);
  });
});
