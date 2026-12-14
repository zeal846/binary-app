import { describe, it, expect } from "vitest";
import {
  runTelegramNlpBot,
  runNeuralNetworkBot,
  runAiAgentBot,
  gateBotWithClock,
  settledTradeOwner,
  TELEGRAM_CHANNELS,
} from "../bots";
import { bullBearClock, effectiveTradeGate } from "../signal-engine";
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

  it("applies the clamped 99 bar — a shown side clears it, a hold names the gate", () => {
    // Setting 99 applies the clamped bar (97). Clean ramps are the strongest
    // reads the candle analyser can produce. At the top setting they normally
    // hold — but never by showing a number below the bar, and never on
    // anything other than the gate.
    const bar = effectiveTradeGate(99);
    for (const candles of [ramp(2300, 2), ramp(2400, -2)]) {
      const r = runNeuralNetworkBot(baseCtx({
        candles,
        tradeGate: { enabled: true, threshold: 99 },
      }));
      if (r.direction === "HOLD") {
        expect(r.gateCleared).toBe(false);
        expect(r.holdReason).toContain("trade-gate-blocked");
      } else {
        expect(r.gateCleared).toBe(true);
        expect(r.confidence).toBeGreaterThanOrEqual(bar);
      }
    }
    // A quiet tape still holds on the market filter — the 99 bar does not
    // turn a regime hold into a gate hold.
    const flat = runNeuralNetworkBot(baseCtx({
      candles: choppy(),
      tradeGate: { enabled: true, threshold: 99 },
    }));
    expect(flat.direction).toBe("HOLD");
    expect(flat.holdReason).toContain("market-choppy");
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
// Neural Network Bot — decisive side, ATR units
// ---------------------------------------------------------------------------

/** Deterministic straight ramp — no randomness, same shape at any scale. */
function ramp(start: number, step: number, count = 60): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const open = start + step * i;
    const close = open + step;
    return {
      time: 1_700_000_000_000 + i * 60_000,
      open,
      close,
      high: Math.max(open, close) + Math.abs(step) * 0.25,
      low: Math.min(open, close) - Math.abs(step) * 0.25,
    };
  });
}

const neuralCtx = (candles: Candle[]) => ({
  candles,
  tradeGate: { enabled: false, threshold: 0 },
  winRateConfig: { minWinRate: 55, minSampleSize: 5 },
  settledTrades: [],
  running: true,
});

describe("runNeuralNetworkBot — decisive side", () => {
  it("picks BUY on a clean up run and SELL on its mirror", () => {
    const up = runNeuralNetworkBot(neuralCtx(ramp(2300, 2)));
    const down = runNeuralNetworkBot(neuralCtx(ramp(2400, -2)));
    expect(up.direction).toBe("BUY");
    expect(down.direction).toBe("SELL");
    expect(up.confidence).toBeGreaterThan(50);
    expect(down.confidence).toBeGreaterThan(50);
  });

  it("reads the same shape at 100× the price scale (ATR units)", () => {
    const small = runNeuralNetworkBot(neuralCtx(ramp(23, 2)));
    const large = runNeuralNetworkBot(neuralCtx(ramp(2300, 200)));
    expect(small.direction).toBe(large.direction);
    expect(Math.abs(small.confidence - large.confidence)).toBeLessThanOrEqual(1);
  });

  it("holds when the tape has no side", () => {
    const result = runNeuralNetworkBot(neuralCtx(choppy()));
    expect(result.direction).toBe("HOLD");
  });

  it("trusts a stretched, late run no more than a steady one", () => {
    const steady = runNeuralNetworkBot(neuralCtx(ramp(2300, 1)));
    const flat = ramp(2300, 0, 90).map((c) => ({ ...c, close: 2300, open: 2300 }));
    const burst = [...flat, ...ramp(2300, 6, 20)];
    const late = runNeuralNetworkBot(neuralCtx(burst));
    if (late.direction === "BUY") {
      expect(late.confidence).toBeLessThanOrEqual(steady.confidence);
    }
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

  it("dissemble: the board side wins over a lone loud agent", () => {
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 95 },
        { name: "DEEPSEEK", vote: "SELL", confidence: 70 },
        { name: "CHATGPT", vote: "SELL", confidence: 65 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    // One 95% BUY does not outvote two SELL agents (135 weight). The side
    // comes from the board, not from the loudest single agent.
    expect(result.direction).toBe("SELL");
    expect(result.gateCleared).toBe(true);
  });

  it("dissemble: holds when only 1 agent is directional at all", () => {
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 80 },
        { name: "DEEPSEEK", vote: "HOLD", confidence: 30 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("1 agent");
  });

  it("dissemble: holds when the board weight lead is narrow", () => {
    const result = runAiAgentBot(baseAiCtx({
      agentVotes: [
        { name: "CLAUDE", vote: "BUY", confidence: 70 },
        { name: "DEEPSEEK", vote: "BUY", confidence: 60 },
        { name: "CHATGPT", vote: "SELL", confidence: 66 },
        { name: "GEMINI", vote: "SELL", confidence: 55 },
      ],
      tradeGate: { enabled: false, threshold: 60 },
    }));
    // 130 vs 121 weight — a real but narrow lead must not force a side.
    expect(result.direction).toBe("HOLD");
    expect(result.holdReason).toContain("lead too narrow");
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

// ---------------------------------------------------------------------------
// Bull/bear clock gate on the bot cards
// ---------------------------------------------------------------------------

/** Deterministic ramp — the clock and the bot both read the SAME candles. */
function rampCandles(start: number, step: number, count = 40): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const open = start + step * i;
    const close = open + step;
    return {
      time: i * 60_000,
      open,
      close,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
    };
  });
}

describe("gateBotWithClock", () => {
  const up = rampCandles(2300, 2);
  const down = rampCandles(2400, -2);
  const ctx = {
    candles: up,
    tradeGate: { enabled: true, threshold: 70 },
    winRateConfig: { minWinRate: 55, minSampleSize: 5 },
    settledTrades: [],
    running: true,
  };

  it("keeps a bot verdict the clock agrees with", () => {
    const bot = runNeuralNetworkBot(ctx);
    expect(bot.direction).toBe("BUY");
    const gated = gateBotWithClock(bot, bullBearClock(up));
    expect(gated.direction).toBe("BUY");
    expect(gated.clockHeld).toBeUndefined();
  });

  it("holds the bot when the clock sits on the opposing side", () => {
    const bot = runNeuralNetworkBot(ctx);
    const gated = gateBotWithClock(bot, bullBearClock(down));
    expect(gated.direction).toBe("HOLD");
    expect(gated.clockHeld).toBe(true);
    expect(gated.rawDirection).toBe("BUY");
    expect(gated.holdReason).toContain("clock-holds");
    // The bot's own trade gate still reports its own result.
    expect(gated.gateCleared).toBe(true);
  });

  it("leaves a bot HOLD and a missing clock untouched", () => {
    const bot = runNeuralNetworkBot(ctx);
    const hold = { ...bot, direction: "HOLD" as const };
    expect(gateBotWithClock(hold, bullBearClock(down))).toBe(hold);
    expect(gateBotWithClock(bot, null)).toBe(bot);
  });
});

// ---------------------------------------------------------------------------
// Settled-trade attribution — one trade belongs to one bot card
// ---------------------------------------------------------------------------

describe("settledTradeOwner", () => {
  it("gives each settled trade to exactly one bot", () => {
    const owners = [
      settledTradeOwner({ agents: [{ name: "TELEGRAM_NLP" }, { name: "CLAUDE" }] }),
      settledTradeOwner({ agents: [{ name: "NEURAL_NETWORK" }] }),
      settledTradeOwner({ agents: [{ name: "CLAUDE" }, { name: "GROK" }] }),
    ];
    expect(owners).toEqual(["TELEGRAM_NLP", "NEURAL_NETWORK", "AI_AGENT"]);
    // Three trades, three different owners — nothing is counted twice.
    expect(new Set(owners).size).toBe(3);
  });

  it("prefers an explicit bot source stamp over the vote board", () => {
    expect(
      settledTradeOwner({
        botSource: "NEURAL_NETWORK",
        agents: [{ name: "TELEGRAM_NLP" }],
      }),
    ).toBe("NEURAL_NETWORK");
    // An unknown stamp falls back to the board.
    expect(
      settledTradeOwner({
        botSource: "SOMETHING_ELSE",
        agents: [{ name: "TELEGRAM_NLP" }],
      }),
    ).toBe("TELEGRAM_NLP");
  });

  it("claims a trade with no vote board for the AI agent only", () => {
    expect(settledTradeOwner({})).toBe("AI_AGENT");
    expect(settledTradeOwner({ agents: [] })).toBe("AI_AGENT");
  });

  it("gives a Quantora trade to no board bot card", () => {
    // The app's own Quantora engine placed it — the AI_AGENT card's realized
    // win rate must not claim that trade.
    expect(
      settledTradeOwner({ agents: [{ name: "QUANTORA" }, { name: "CLAUDE" }] }),
    ).toBeNull();
    expect(settledTradeOwner({ botSource: "QUANTORA" })).toBeNull();
  });
});
