import { describe, expect, it } from "vitest";
import {
  computeAgentWeights,
  type BoosterSignalLike,
  type BoosterTradeLike,
} from "../booster";

/**
 * One agent, 10 settled trades in the context:
 *   - 6 trades on the 1m timeframe (expiry 60s) — ALL lost
 *   - 4 trades on the 30s timeframe (expiry 30s) — ALL won
 * The agent voted the executed direction on every trade.
 */
const signals: BoosterSignalLike[] = Array.from({ length: 10 }, (_, i) => ({
  tradeId: `t${i}`,
  agents: [{ name: "AGENT_A", vote: "BUY" as const, confidence: 90 }],
}));

const settled: BoosterTradeLike[] = [
  // 1m slice — 6 losses (agent proven wrong ON this timeframe).
  ...Array.from({ length: 6 }, (_, i) => ({
    id: `t${i}`,
    direction: "BUY",
    status: "loss" as const,
    broker: "pocketoption",
    accountType: "demo",
    expirySeconds: 60,
  })),
  // 30s slice — 4 wins (not enough for the ≥5 timeframe sample floor).
  ...Array.from({ length: 4 }, (_, i) => ({
    id: `t${6 + i}`,
    direction: "BUY",
    status: "win" as const,
    broker: "pocketoption",
    accountType: "demo",
    expirySeconds: 30,
  })),
];

const BROKER = "pocketoption";
const ACCOUNT = "demo";

describe("computeAgentWeights — per-timeframe blend", () => {
  it("context-only weight (no timeframe argument)", () => {
    const w = computeAgentWeights(signals, settled, BROKER, ACCOUNT);
    expect(w["AGENT_A"]).toBeDefined();
    expect(w["AGENT_A"]).toBeGreaterThan(0.5);
    expect(w["AGENT_A"]).toBeLessThan(2.0);
  });

  it("demotes an agent proven wrong ON the active timeframe (≥5 samples)", () => {
    const ctxOnly = computeAgentWeights(signals, settled, BROKER, ACCOUNT);
    const blended = computeAgentWeights(
      signals,
      settled,
      BROKER,
      ACCOUNT,
      60, // the losing timeframe — 6 settled calls
    );
    // The 1m slice is all losses → blended weight must fall below the
    // context-only weight, floor stays at MIN_AGENT_WEIGHT.
    expect(blended["AGENT_A"]).toBeLessThan(ctxOnly["AGENT_A"]!);
    expect(blended["AGENT_A"]).toBeGreaterThanOrEqual(0.5);
  });

  it("ignores the timeframe slice below the ≥5 sample floor", () => {
    const ctxOnly = computeAgentWeights(signals, settled, BROKER, ACCOUNT);
    const sliced = computeAgentWeights(
      signals,
      settled,
      BROKER,
      ACCOUNT,
      30, // only 4 settled calls — under the sample floor
    );
    expect(sliced["AGENT_A"]).toBe(ctxOnly["AGENT_A"]);
  });

  it("falls back to context accuracy when the timeframe has no history", () => {
    const ctxOnly = computeAgentWeights(signals, settled, BROKER, ACCOUNT);
    const empty = computeAgentWeights(
      signals,
      settled,
      BROKER,
      ACCOUNT,
      600, // 10m — no settled trades
    );
    expect(empty["AGENT_A"]).toBe(ctxOnly["AGENT_A"]);
  });
});
