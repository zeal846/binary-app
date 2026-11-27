import { describe, expect, it } from "vitest";
import {
  buildMarketScoreReport,
  buildSessionUpdate,
  buildStandbyHoldReport,
  buildTradeOutcomeReport,
  computeMarketScore,
} from "@/convex/lib/alertReports";
import { DEFAULT_SETTINGS, MIN_DAILY_ORDER_LIMIT } from "@/convex/lib/constants";

const NOW = Date.UTC(2026, 7, 15, 14, 30); // a Friday 14:30 UTC

describe("computeMarketScore", () => {
  it("derives every requested dimension from real inputs (0-100 each)", () => {
    const score = computeMarketScore({
      pair: "Gold OTC",
      timeframe: "30s",
      now: NOW,
      latestConfidence: 92,
      consensusAvg: 88,
      buyShare: 70,
      sellShare: 25,
      dissentAvg: 12,
      volatilityRatio: 1.1,
      cycles: 40,
      newsImpact: 0,
      sessionLiquidity: 95,
      winRate: 78,
      goldPrice: 2460.5,
      goldDeltaPct: 0.3,
      maxAgentConviction: 80,
      maxDissent: 20,
      agentVoteSplit: { buyShare: 70, sellShare: 25 },
      source: "test",
    });

    expect(score.pair).toBe("Gold OTC");
    expect(score.timeframe).toBe("30s");
    const keys = score.dimensions.map((d) => d.key);
    expect(keys).toEqual([
      "whales",
      "volume",
      "liquidity",
      "orderFlow",
      "sentiment",
      "confidence",
      "risk",
    ]);
    for (const d of score.dimensions) {
      expect(d.value).toBeGreaterThanOrEqual(0);
      expect(d.value).toBeLessThanOrEqual(100);
      expect(d.source.length).toBeGreaterThan(0);
    }
    expect(score.overall).toBeGreaterThanOrEqual(0);
    expect(score.overall).toBeLessThanOrEqual(100);
    // Strong bullish ensemble + deep London/NY liquidity → high overall.
    expect(score.overall).toBeGreaterThan(60);
    // Confidence dimension mirrors the latest real consensus.
    expect(score.dimensions.find((d) => d.key === "confidence")!.value).toBe(92);
    // Order flow follows the real gold move direction (up → bullish).
    expect(score.dimensions.find((d) => d.key === "orderFlow")!.value).toBeGreaterThan(50);
  });

  it("raises risk (and lowers overall) when dissent + volatility + news pressure rise", () => {
    const baseInput: Parameters<typeof computeMarketScore>[0] = {
      pair: "Gold OTC",
      timeframe: "1m",
      now: NOW,
      latestConfidence: 90,
      consensusAvg: 90,
      buyShare: 60,
      sellShare: 30,
      dissentAvg: 8,
      volatilityRatio: 1.0,
      cycles: 20,
      newsImpact: 0,
      sessionLiquidity: 80,
      winRate: 70,
      goldPrice: null,
      goldDeltaPct: null,
      maxAgentConviction: 70,
      maxDissent: 15,
      agentVoteSplit: { buyShare: 60, sellShare: 30 },
      source: "test",
    };
    const calm = computeMarketScore(baseInput);
    const choppy = computeMarketScore({
      ...baseInput,
      dissentAvg: 65,
      volatilityRatio: 1.9,
      newsImpact: 100,
    });
    const riskOf = (s: typeof calm) =>
      s.dimensions.find((d) => d.key === "risk")!.value;
    expect(riskOf(choppy)).toBeGreaterThan(riskOf(calm));
    expect(choppy.overall).toBeLessThan(calm.overall);
  });

  it("is honest about missing data (no cycles → neutral dimensions, no fabrication)", () => {
    const score = computeMarketScore({
      pair: "Gold OTC",
      timeframe: "10s",
      now: NOW,
      latestConfidence: null,
      consensusAvg: null,
      buyShare: 0,
      sellShare: 0,
      dissentAvg: null,
      volatilityRatio: null,
      cycles: 0,
      newsImpact: 0,
      sessionLiquidity: 20,
      winRate: null,
      goldPrice: null,
      goldDeltaPct: null,
      maxAgentConviction: null,
      maxDissent: null,
      agentVoteSplit: null,
      source: "no cycles yet",
    });
    const sentiment = score.dimensions.find((d) => d.key === "sentiment")!;
    expect(sentiment.value).toBe(50);
    expect(sentiment.source).toContain("no cycles yet");
  });
});

describe("buildTradeOutcomeReport", () => {
  it("carries instrument, mode, signal vector, outcome and session stats", () => {
    const r = buildTradeOutcomeReport({
      broker: "pocketoption",
      brokerLabel: "POCKET OPTION",
      accountType: "live",
      direction: "BUY",
      mode: "auto",
      status: "win",
      amount: 25,
      payoutPct: 85,
      confidence: 93,
      result: 21.25,
      openedAt: NOW,
      closedAt: NOW + 30_000,
      pair: "Gold OTC",
      sessionStats: { count: 12, wins: 9, losses: 3, net: 64.2, winRate: 75 },
    });
    expect(r.subject).toContain("BINARY AI TRADE OUTCOME REPORT");
    // Pairs render title-case (“Gold OTC”), matching the pair config label.
    expect(r.subject).toContain("Gold OTC [POCKET OPTION]");
    expect(r.subject).toContain("BUY");
    expect(r.subject).toContain("WIN");
    expect(r.body).toContain("POCKET OPTION");
    expect(r.body).toContain("AUTO");
    expect(r.body).toContain("BUY");
    expect(r.body).toContain("WIN");
    expect(r.body).toContain("9 / 3"); // wins / losses
    expect(r.body).toContain("75%"); // win rate
    expect(r.html).toContain("HISTORICAL SESSION STATS");
    expect(r.html).toContain("21.25");
  });
});

describe("buildSessionUpdate", () => {
  it("reports the active session, news filter and session analytics", () => {
    const r = buildSessionUpdate({
      now: NOW,
      active: [
        {
          id: "london",
          name: "London",
          abbrev: "LON",
          region: "EUR",
          openUTC: 7,
          closeUTC: 16,
          progress: 0.83,
        },
      ],
      next: { name: "New York", abbrev: "NY", ms: 90 * 60_000 },
      newsEvents: [
        { title: "US Initial Jobless Claims", currency: "USD", impact: "medium", at: NOW + 60_000, windowMin: 12 },
      ],
      newsFilterEnabled: true,
      haltedBy: {
        title: "US Initial Jobless Claims",
        currency: "USD",
        impact: "medium",
        at: NOW + 60_000,
        windowMin: 12,
      },
      analytics: { count: 5, wins: 4, losses: 1, winRate: 80, net: 30 },
    });
    expect(r.subject).toContain("BINARY AI SESSION UPDATE");
    expect(r.subject).toContain("LON");
    // Session rows render the abbrev in the ASCII body (full names in HTML).
    expect(r.body).toContain("LON");
    expect(r.body).toContain("Jobless Claims");
    // Session performance rows: trades / win rate / P&L (no W/L split row).
    expect(r.body).toContain("Trades           : 5");
    expect(r.body).toContain("Win rate         : 80%");
    expect(r.body).toContain("Session P&L");
    expect(r.html).toContain("SESSION PERFORMANCE");
  });
});

describe("buildMarketScoreReport", () => {
  it("renders pair, timeframe, overall score and every dimension", () => {
    const score = computeMarketScore({
      pair: "Gold OTC",
      timeframe: "3m",
      now: NOW,
      latestConfidence: 91,
      consensusAvg: 87,
      buyShare: 65,
      sellShare: 25,
      dissentAvg: 15,
      volatilityRatio: 1.2,
      cycles: 30,
      newsImpact: 40,
      sessionLiquidity: 80,
      winRate: 72,
      goldPrice: 2458.1,
      goldDeltaPct: -0.1,
      maxAgentConviction: 75,
      maxDissent: 25,
      agentVoteSplit: { buyShare: 65, sellShare: 25 },
      source: "test",
    });
    const r = buildMarketScoreReport(score, {
      goldPrice: 2458.1,
      winRate: 72,
      connectedBrokers: 2,
    });
    expect(r.subject).toContain("BINARY AI MARKET SCORE");
    expect(r.subject).toContain("Gold OTC");
    expect(r.subject).toContain("3m");
    expect(r.subject).toContain(`/100`);
    expect(r.body).toContain("OVERALL SCORE");
    for (const label of [
      "Whales",
      "Volume",
      "Liquidity",
      "Order flow",
      "Sentiment",
      "Confidence",
      "Risk",
    ]) {
      expect(r.body).toContain(label);
    }
    expect(r.html).toContain("SCORE DIMENSIONS");
  });
});

describe("buildStandbyHoldReport", () => {
  it("explains the real guard that held the entry and the standby state", () => {
    const r = buildStandbyHoldReport({
      reason: "payout",
      direction: "BUY",
      consensus: 92,
      payout: 80,
      minPayout: 85,
      dissent: 8,
      volatility: 1.05,
      at: NOW,
      pair: "Gold OTC",
      sessionStats: { count: 6, wins: 5, losses: 1, winRate: 83.33, net: 32.5 },
    });
    expect(r.subject).toContain("BINARY AI STANDBY HOLD");
    expect(r.subject).toContain("PAYOUT GUARD");
    expect(r.subject).toContain("BUY");
    expect(r.body).toContain("MACHINE IS ON STANDBY — NO TRADE PLACED");
    expect(r.body).toContain("Payout guard");
    expect(r.body).toContain("80% vs guard 85%");
    expect(r.body).toContain("5 / 1");
    expect(r.body).toContain("83%"); // win rate (rounded by the report)
    expect(r.html).toContain("STANDBY — NO TRADE PLACED");
  });

  it("labels dissent and spike holds honestly", () => {
    const dissent = buildStandbyHoldReport({
      reason: "dissent",
      direction: "SELL",
      consensus: 90,
      payout: 85,
      minPayout: 80,
      dissent: 55,
      volatility: 1.0,
      at: NOW,
      pair: "Gold OTC",
      sessionStats: { count: 1, wins: 0, losses: 1, winRate: 0, net: -10 },
    });
    expect(dissent.subject).toContain("DISSENT GUARD");
    expect(dissent.body).toContain("Dissent guard");
    expect(dissent.body).toContain("55%");
    const spike = buildStandbyHoldReport({
      reason: "spike",
      direction: "BUY",
      consensus: 93,
      payout: 85,
      minPayout: 80,
      dissent: 10,
      volatility: 1.8,
      at: NOW,
      pair: "Gold OTC",
      sessionStats: { count: 0, wins: 0, losses: 0, winRate: 0, net: 0 },
    });
    expect(spike.subject).toContain("VOLATILITY SPIKE GUARD");
    expect(spike.body).toContain("Volatility spike guard");
    expect(spike.body).toContain("1.80×");
  });
});

describe("daily order budget defaults", () => {
  it("defaults the budget ON with a floor of 3 (no cap to infinity)", () => {
    expect(DEFAULT_SETTINGS.dailyOrderBudgetEnabled).toBe(true);
    expect(MIN_DAILY_ORDER_LIMIT).toBe(3);
    expect(DEFAULT_SETTINGS.dailyOrderLimit).toBe(3);
  });
});
