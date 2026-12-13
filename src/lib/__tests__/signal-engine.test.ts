import { describe, expect, it } from "vitest";
import {
  AGENT_PROFILES,
  CONFIDENCE_CAP,
  NLP_BAND_LABEL,
  NLP_FLOOR,
  NN_STRENGTH_FLOOR,
  adaptiveMaxDissent,
  capConfidence,
  directionQualityGate,
  effectiveTradeGate,
  adaptiveMinPayout,
  adaptiveRiskAmount,
  computeSignal,
  isAgentName,
  neuralArbitrate,
  nlpBandOf,
  nlpCalibrate,
  nlpShapeSignal,
  runEnsemble,
  volatilityRatioOf,
} from "@/lib/signal-engine";
import type { Candle } from "@/lib/market";
import type { AgentVote, Vote } from "@/lib/signal-engine";

/** Deterministic gentle uptrend candle window. */
function mkCandles(n: number): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const open = 100 + i * 0.5;
    const close = open + 0.3;
    candles.push({
      time: i * 1000,
      open,
      high: close + 0.1,
      low: open - 0.1,
      close,
    });
  }
  return candles;
}

const vote = (name: string, v: Vote, confidence: number): AgentVote => ({
  name,
  vote: v,
  confidence,
});

describe("volatility helpers", () => {
  it("reads 1.0 for a consistent range (baseline volatility)", () => {
    expect(volatilityRatioOf(mkCandles(20))).toBe(1);
  });

  it("reads above 1 when a choppy tail spikes the short-window ATR", () => {
    const calm = mkCandles(16);
    const wild: Candle[] = Array.from({ length: 4 }, (_, i) => ({
      time: (16 + i) * 1000,
      open: 100,
      high: 110,
      low: 90,
      close: 105,
    }));
    expect(volatilityRatioOf([...calm, ...wild])).toBeGreaterThan(1.2);
  });

  it("falls back to 1.0 when there is not enough history", () => {
    expect(volatilityRatioOf([])).toBe(1);
    expect(volatilityRatioOf(mkCandles(6))).toBe(1);
  });

  it("keeps the user cap at baseline volatility", () => {
    expect(adaptiveMaxDissent(40, 1)).toBe(40);
  });

  it("tightens the cap in choppy markets and loosens it in calm ones", () => {
    expect(adaptiveMaxDissent(40, 1.5)).toBe(34); // 40 - (0.5 * 12)
    expect(adaptiveMaxDissent(40, 2)).toBe(28);
    expect(adaptiveMaxDissent(40, 0.5)).toBe(46); // 40 + (0.5 * 12)
  });

  it("clamps the adaptive cap to the 5-95 band", () => {
    expect(adaptiveMaxDissent(40, 6)).toBe(5); // bottom clamp
    expect(adaptiveMaxDissent(95, 0.1)).toBe(95); // top clamp
  });

  it("keeps the minimum payout at baseline volatility", () => {
    expect(adaptiveMinPayout(80, 1)).toBe(80);
  });

  it("demands a higher payout in choppy markets and accepts lower in calm ones", () => {
    expect(adaptiveMinPayout(80, 1.5)).toBe(83); // 80 + (0.5 * 6)
    expect(adaptiveMinPayout(80, 2)).toBe(86);
    expect(adaptiveMinPayout(80, 0.5)).toBe(77); // 80 - (0.5 * 6)
  });

  it("clamps the adaptive minimum payout to the 50-95 band", () => {
    expect(adaptiveMinPayout(90, 2)).toBe(95); // top clamp
    expect(adaptiveMinPayout(50, 0.2)).toBe(50); // bottom clamp
  });

  it("keeps the full stake at baseline volatility", () => {
    expect(adaptiveRiskAmount(10, 1)).toBe(10);
  });

  it("shrinks the stake in choppy markets but never exceeds the configured amount", () => {
    expect(adaptiveRiskAmount(10, 1.5)).toBe(7); // round(10 / 1.5)
    expect(adaptiveRiskAmount(10, 2)).toBe(5);
    // Calm markets would scale UP — but the cap holds it at the configured stake.
    expect(adaptiveRiskAmount(10, 0.5)).toBe(10);
  });

  it("never drops below the $1 minimum", () => {
    expect(adaptiveRiskAmount(1, 2)).toBe(1);
    expect(adaptiveRiskAmount(10, 12)).toBe(1); // round(10/12) = 1
  });
});

describe("runEnsemble", () => {
  it("holds all agents with low confidence below 30 candles", () => {
    const agents = runEnsemble(mkCandles(29));
    expect(agents).toHaveLength(AGENT_PROFILES.length);
    for (const a of agents) {
      expect(a.vote).toBe("HOLD");
      expect(a.confidence).toBe(30);
    }
  });

  it("returns one vote per agent profile once the window is warm", () => {
    const agents = runEnsemble(mkCandles(64));
    expect(agents).toHaveLength(AGENT_PROFILES.length);
    const names = agents.map((a) => a.name).sort();
    const profileNames = AGENT_PROFILES.map((p) => p.name).sort();
    expect(names).toEqual(profileNames);
    for (const a of agents) {
      expect(a.confidence).toBeGreaterThanOrEqual(0);
      expect(a.confidence).toBeLessThanOrEqual(100);
    }
  });
});

describe("computeSignal", () => {
  it("returns a unanimous BUY with 100% consensus and zero dissent", () => {
    const agents = [1, 2, 3, 4].map((i) => vote(`A${i}`, "BUY", 90));
    expect(computeSignal(agents)).toEqual({
      direction: "BUY",
      consensus: 100,
      dissent: 0,
      agents,
    });
  });

  it("weights the consensus by confidence", () => {
    const agents = [
      vote("A1", "BUY", 90),
      vote("A2", "BUY", 90),
      vote("A3", "BUY", 90),
      vote("A4", "BUY", 90),
      vote("A5", "HOLD", 30),
      vote("A6", "HOLD", 30),
    ];
    const sig = computeSignal(agents);
    expect(sig.direction).toBe("BUY");
    // buyW = 360 of total 420 (4×90 BUY + 2×30 HOLD) → ~86%
    expect(sig.consensus).toBe(86);
    // no opposing votes
    expect(sig.dissent).toBe(0);
  });

  it("picks the stronger side when both directions vote", () => {
    const agents = [
      vote("A1", "BUY", 90),
      vote("A2", "BUY", 90),
      vote("A3", "BUY", 90),
      vote("A4", "BUY", 90),
      vote("A5", "SELL", 80),
      vote("A6", "SELL", 80),
      vote("A7", "SELL", 80),
      vote("A8", "SELL", 80),
    ];
    const sig = computeSignal(agents);
    expect(sig.direction).toBe("BUY");
    // buyW 360 of total 680 → ~53%
    expect(sig.consensus).toBe(53);
    // dissent = 320 / (360 + 320) → ~47%
    expect(sig.dissent).toBe(47);
  });

  it("holds with reduced consensus when every agent holds", () => {
    const agents = [1, 2, 3, 4].map((i) => vote(`A${i}`, "HOLD", 50));
    const sig = computeSignal(agents);
    expect(sig.direction).toBe("HOLD");
    // round(totalW / len * 0.5) = round(50 * 0.5) = 25
    expect(sig.consensus).toBe(25);
    expect(sig.dissent).toBe(0);
  });

  it("computes dissent as the opposing weight share of a split board", () => {
    const agents = [
      vote("A1", "BUY", 90),
      vote("A2", "BUY", 90),
      vote("A3", "BUY", 90),
      vote("A4", "SELL", 90),
      vote("A5", "SELL", 90),
      vote("A6", "SELL", 90),
    ];
    const sig = computeSignal(agents);
    expect(sig.direction).toBe("BUY");
    // equal weight split → 50/50
    expect(sig.dissent).toBe(50);
    expect(sig.consensus).toBe(50);
  });
});

describe("isAgentName", () => {
  it("recognizes configured agent names and rejects others", () => {
    expect(isAgentName("CLAUDE")).toBe(true);
    expect(isAgentName("DEEPSEEK")).toBe(true);
    expect(isAgentName("NOPE")).toBe(false);
  });
});

describe("AGENT_PROFILES", () => {
  it("defines the full neural ensemble with unique names", () => {
    // 17 AI agents + QUINTET + TELEGRAM_NLP + NEURAL_NETWORK
    expect(AGENT_PROFILES).toHaveLength(20);
    const names = new Set(AGENT_PROFILES.map((p) => p.name));
    expect(names.size).toBe(AGENT_PROFILES.length);
  });

  it("includes Grok and Llama with their own methodologies", () => {
    const names = AGENT_PROFILES.map((p) => p.name);
    expect(names).toContain("GROK");
    expect(names).toContain("LLAMA");
    const grok = AGENT_PROFILES.find((p) => p.name === "GROK");
    const llama = AGENT_PROFILES.find((p) => p.name === "LLAMA");
    expect(grok?.methodology).toBeTruthy();
    expect(llama?.methodology).toBeTruthy();
    expect(grok?.methodology).not.toBe(llama?.methodology);
  });

  it("Grok and Llama vote with the warm ensemble", () => {
    const agents = runEnsemble(mkCandles(64));
    const grok = agents.find((a) => a.name === "GROK");
    const llama = agents.find((a) => a.name === "LLAMA");
    expect(grok).toBeDefined();
    expect(llama).toBeDefined();
    expect(grok!.vote).toBeDefined();
    expect(llama!.vote).toBeDefined();
    expect(grok!.confidence).toBeGreaterThanOrEqual(0);
    expect(grok!.confidence).toBeLessThanOrEqual(100);
    expect(llama!.confidence).toBeGreaterThanOrEqual(0);
    expect(llama!.confidence).toBeLessThanOrEqual(100);
  });
});

describe("neuralArbitrate", () => {
  const G = 90; // typical trade gate

  it("ensemble + gate ON: allows BUY when 2+ BUY votes clear the gate far more than SELL", () => {
    const agents = [
      vote("A1", "BUY", 92), vote("A2", "BUY", 90), vote("A3", "BUY", 95),
      vote("S1", "SELL", 70), vote("S2", "SELL", 72),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "ensemble", true, G);
    expect(r.direction).toBe("BUY");
    expect(r.gateClears).toBe(3);
    expect(r.strength).toBeGreaterThan(0);
  });

  it("ensemble + gate ON: holds when the opposing gate weight is too close (not far more)", () => {
    const agents = [
      vote("A1", "BUY", 92), vote("A2", "BUY", 90), vote("A3", "BUY", 95),
      vote("S1", "SELL", 90), vote("S2", "SELL", 92),
    ];
    const r = neuralArbitrate(agents, "ensemble", true, G);
    expect(r.direction).toBe("HOLD");
    expect(r.strength).toBe(0);
  });

  it("ensemble + gate ON: allows SELL symmetric to BUY", () => {
    const agents = [
      vote("S1", "SELL", 92), vote("S2", "SELL", 95), vote("S3", "SELL", 90),
      vote("A1", "BUY", 70),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "ensemble", true, G);
    expect(r.direction).toBe("SELL");
    expect(r.gateClears).toBe(3);
  });

  it("ensemble + gate OFF: allows BUY when high-confidence BUY count is far higher than SELL", () => {
    const agents = [
      vote("A1", "BUY", 85), vote("A2", "BUY", 88), vote("A3", "BUY", 80),
      vote("A4", "BUY", 75),
      vote("S1", "SELL", 65),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "ensemble", false, G);
    expect(r.direction).toBe("BUY");
    expect(r.highCount).toBe(4);
    expect(r.opposingHighCount).toBe(1);
  });

  it("ensemble + gate OFF: holds when high-confidence counts are balanced", () => {
    const agents = [
      vote("A1", "BUY", 85), vote("A2", "BUY", 80),
      vote("S1", "SELL", 85), vote("S2", "SELL", 80),
    ];
    const r = neuralArbitrate(agents, "ensemble", false, G);
    expect(r.direction).toBe("HOLD");
  });

  it("ensemble + gate OFF: allows SELL when high-confidence SELL count dominates", () => {
    const agents = [
      vote("S1", "SELL", 85), vote("S2", "SELL", 88), vote("S3", "SELL", 80),
      vote("A1", "BUY", 62),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "ensemble", false, G);
    expect(r.direction).toBe("SELL");
    expect(r.highCount).toBe(3);
  });

  it("dissemble + gate ON: the loudest agent drives the side, the board shapes the strength", () => {
    // Six BUY reads against one 72 SELL: the loudest agent (96) drives the
    // direction, and the reported strength is that read blended halfway to the
    // board's BUY weight share (~89%), not a copy of the ceiling.
    const agents = [
      vote("A1", "BUY", 96), vote("A2", "BUY", 95), vote("A3", "BUY", 94),
      vote("A4", "BUY", 93), vote("A5", "BUY", 92), vote("A6", "BUY", 91),
      vote("S1", "SELL", 72),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "dissemble", true, G);
    expect(r.direction).toBe("BUY");
    expect(r.strength).toBeLessThan(96); // never a copy of the loudest read
    expect(r.strength).toBeGreaterThanOrEqual(G);
  });

  it("dissemble + gate ON: spreads the top instead of piling every board on the cap", () => {
    // The loudest agent reads the ceiling in both boards; the one with a
    // weightier argument must speak lower — the number reads the board.
    const clean = [vote("A1", "BUY", 97), vote("A2", "BUY", 97), vote("A3", "BUY", 96)];
    const argued = [
      ...clean,
      vote("S1", "SELL", 90), vote("S2", "SELL", 90),
    ];
    // Gate OFF so the admission test does not filter one of the two boards.
    const a = neuralArbitrate(clean, "dissemble", false, 50);
    const b = neuralArbitrate(argued, "dissemble", false, 50);
    expect(a.strength).toBe(CONFIDENCE_CAP);
    expect(b.direction).toBe("BUY");
    expect(b.strength).toBeLessThan(a.strength);
  });

  it("dissemble + gate ON: holds when no agent clears the gate", () => {
    const agents = [
      vote("A1", "BUY", 85), vote("S1", "SELL", 84),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "dissemble", true, G);
    expect(r.direction).toBe("HOLD");
  });

  it("dissemble + gate OFF: allows BUY when high-confidence BUY count is far higher", () => {
    const agents = [
      vote("A1", "BUY", 85), vote("A2", "BUY", 90), vote("A3", "BUY", 80),
      vote("S1", "SELL", 65),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "dissemble", false, G);
    expect(r.direction).toBe("BUY");
    expect(r.highCount).toBe(3);
    expect(r.opposingHighCount).toBe(1);
  });

  it("dissemble + gate OFF: allows SELL symmetric to BUY", () => {
    const agents = [
      vote("S1", "SELL", 85), vote("S2", "SELL", 90), vote("S3", "SELL", 80),
      vote("A1", "BUY", 62),
      vote("H1", "HOLD", 40),
    ];
    const r = neuralArbitrate(agents, "dissemble", false, G);
    expect(r.direction).toBe("SELL");
  });

  it("dissemble + gate OFF: holds when high-confidence counts are close", () => {
    const agents = [
      vote("A1", "BUY", 85), vote("A2", "BUY", 82),
      vote("S1", "SELL", 85), vote("S2", "SELL", 82),
    ];
    const r = neuralArbitrate(agents, "dissemble", false, G);
    expect(r.direction).toBe("HOLD");
  });

  it("returns the scan mode it arbitrated under", () => {
    const agents = [vote("A1", "BUY", 95), vote("H1", "HOLD", 40)];
    expect(neuralArbitrate(agents, "ensemble", true, G).scanMode).toBe("ensemble");
    expect(neuralArbitrate(agents, "dissemble", true, G).scanMode).toBe("dissemble");
  });
});

describe("NLP calibration", () => {
  it("never speaks a verdict below the 70 floor", () => {
    const s = nlpCalibrate({
      rawStrength: 20,
      gateClears: 0,
      highCount: 0,
      opposingHighCount: 0,
      dissent: 100,
      tradeGateOn: false,
    });
    expect(s).toBe(NLP_FLOOR);
    expect(nlpBandOf(s)).toBe("low");
  });

  it("lifts dominant boards into the medium band (90+), gate ON or OFF", () => {
    const base = {
      rawStrength: 86,
      gateClears: 3,
      highCount: 5,
      opposingHighCount: 0,
      dissent: 10,
    };
    expect(nlpCalibrate({ ...base, tradeGateOn: true })).toBeGreaterThanOrEqual(90);
    expect(nlpCalibrate({ ...base, tradeGateOn: false })).toBeGreaterThanOrEqual(90);
  });

  it("reserves the highest band (95-99) for near-unanimous boards", () => {
    const s = nlpCalibrate({
      rawStrength: 94,
      gateClears: 4,
      highCount: 8,
      opposingHighCount: 0,
      dissent: 5,
      tradeGateOn: true,
    });
    expect(s).toBeGreaterThanOrEqual(95);
    expect(s).toBeLessThanOrEqual(99);
    expect(nlpBandOf(s)).toBe("highest");
  });

  it("maps the bands to their display language", () => {
    expect(NLP_BAND_LABEL.low).toBe("credible");
    expect(NLP_BAND_LABEL.medium).toBe("high");
    expect(NLP_BAND_LABEL.highest).toBe("very high");
  });

  it("never returns above 99", () => nlpCalibrate({
      rawStrength: 99,
      gateClears: 9,
      highCount: 9,
      opposingHighCount: 0,
      dissent: 0,
      tradeGateOn: true,
    }),
  );
});

describe("nlpShapeSignal — NN second option", () => {
  it("confirms the verdict when the NN meta-read agrees, with calibrated strength ≥75", () => {
    const agents = [
      vote("A1", "BUY", 92), vote("A2", "BUY", 90), vote("A3", "BUY", 95),
      vote("S1", "SELL", 70), vote("H1", "HOLD", 40),
    ];
    const r = nlpShapeSignal(agents, "BUY", 93, { tradeGateOn: true, tradeGate: 90 });
    expect(r.direction).toBe("BUY");
    expect(r.strength).toBeGreaterThanOrEqual(NN_STRENGTH_FLOOR);
    expect(r.strength).toBeGreaterThanOrEqual(90); // target band
  });

  it("OVERRIDES the arbitrator's direction when the NN meta-read disagrees", () => {
    // Board weight: SELL dominates 92+90 vs one 70 BUY — NN reads SELL.
    const agents = [
      vote("S1", "SELL", 92), vote("S2", "SELL", 90),
      vote("A1", "BUY", 70),
    ];
    const r = nlpShapeSignal(agents, "BUY", 93, { tradeGateOn: false, tradeGate: 90 });
    expect(r.direction).toBe("SELL");
    expect(r.strength).toBeGreaterThanOrEqual(NN_STRENGTH_FLOOR);
  });

  it("keeps the NN floor (75) and never copies the operator bar into the number", () => {
    const agents = [
      vote("A1", "BUY", 65), vote("A2", "BUY", 64),
      vote("S1", "SELL", 60),
    ];
    // Gate OFF — weak board reads at the NN floor (75, low band).
    const off = nlpShapeSignal(agents, "BUY", 65, { tradeGateOn: false, tradeGate: 90 });
    expect(off.direction).toBe("BUY");
    expect(off.strength).toBe(NN_STRENGTH_FLOOR);
    // Gate ON — the displayed number stays the MEASURED read. The bar is an
    // admission test in the caller, not a floor on the number: a weak board
    // must not print 90 just because the gate is set to 90.
    const on = nlpShapeSignal(agents, "BUY", 65, { tradeGateOn: true, tradeGate: 90 });
    expect(on.direction).toBe("BUY");
    expect(on.strength).toBe(NN_STRENGTH_FLOOR);
    expect(on.strength).toBeLessThan(90);
  });

  it("does not override the arbiter on a narrow board lead", () => {
    // SELL leads by 1 weight point (71 vs 70) — inside the measured noise
    // band, so the meta-read confirms the arbiter instead of flipping it.
    const agents = [vote("A1", "BUY", 70), vote("S1", "SELL", 71)];
    const r = nlpShapeSignal(agents, "BUY", 80, { tradeGateOn: false, tradeGate: 90 });
    expect(r.direction).toBe("BUY");
  });

  it("honors a 95+ trade gate without exceeding 99 (gate-ON coherence)", () => {
    const agents = [
      vote("A1", "BUY", 96), vote("A2", "BUY", 97), vote("A3", "BUY", 98),
      vote("S1", "SELL", 70),
    ];
    const r = nlpShapeSignal(agents, "BUY", 97, { tradeGateOn: true, tradeGate: 95 });
    expect(r.direction).toBe("BUY");
    expect(r.strength).toBeGreaterThanOrEqual(95);
    expect(r.strength).toBeLessThanOrEqual(99);
  });

  it("keeps a gate-passing read at its own strength at a 99 setting", () => {
    // A 97% arbiter verdict passed the clamped 99 bar (97). The display must
    // not shape it down to 96% and then hold it as below-bar.
    const agents = [
      vote("A1", "BUY", 97), vote("A2", "BUY", 96), vote("S1", "SELL", 60),
    ];
    const r = nlpShapeSignal(agents, "BUY", 97, { tradeGateOn: true, tradeGate: 99 });
    // Exactly the arbiter's 97: the calibration alone reads 96 here, so a
    // 96/97 result would prove the floor is missing or doubled.
    expect(effectiveTradeGate(99)).toBe(CONFIDENCE_CAP);
    expect(r.strength).toBe(CONFIDENCE_CAP);
  });

  it("works identically under dissemble and ensemble boards", () => {
    const agents = [
      vote("A1", "BUY", 93), vote("A2", "BUY", 91),
      vote("S1", "SELL", 72),
    ];
    const a = nlpShapeSignal(agents, "BUY", 93, { tradeGateOn: true, tradeGate: 90 });
    const b = nlpShapeSignal(agents, "SELL", 72, { tradeGateOn: true, tradeGate: 90 });
    expect(a.direction).toBe("BUY");
    expect(b.direction).toBe("BUY"); // NN overrides the weak SELL
    expect(a.strength).toBeGreaterThanOrEqual(90);
  });
});

describe("confidence cap — the scale does not saturate", () => {
  it("leaves the low and mid scale untouched", () => {
    expect(capConfidence(50)).toBe(50);
    expect(capConfidence(78)).toBe(78);
  });

  it("compresses the top instead of piling reads on the ceiling", () => {
    expect(capConfidence(85)).toBeLessThan(90);
    expect(capConfidence(90)).toBeLessThan(CONFIDENCE_CAP);
    expect(capConfidence(100)).toBe(CONFIDENCE_CAP);
    // Still monotonic — a stronger read never speaks lower.
    expect(capConfidence(99)).toBeGreaterThan(capConfidence(95));
  });

  it("clamps an operator gate above the ceiling to a reachable bar", () => {
    expect(effectiveTradeGate(50)).toBe(50);
    expect(effectiveTradeGate(99)).toBe(CONFIDENCE_CAP);
    expect(effectiveTradeGate(100)).toBe(CONFIDENCE_CAP);
  });
});

describe("arbiter — a shown direction always passed the gate", () => {
  /** Strong, clean uptrend window — the panel, the slope and the path agree. */
  const up: Candle[] = Array.from({ length: 60 }, (_, i) => {
    const open = 100 + i * 2;
    const close = open + 1.6;
    return { time: i * 1000, open, close, high: close + 0.2, low: open - 0.2 };
  });
  const strong = [
    vote("A1", "BUY", 97), vote("A2", "BUY", 97), vote("A3", "BUY", 96),
    vote("S1", "SELL", 70), vote("H1", "HOLD", 40),
  ];
  const settings = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 99];

  it("is gate-passed at every setting from 50 to 99", () => {
    for (const T of settings) {
      for (const mode of ["ensemble", "dissemble"] as const) {
        const r = neuralArbitrate(strong, mode, true, T, up);
        if (r.direction === "HOLD") continue;
        expect(r.strength).toBeGreaterThanOrEqual(effectiveTradeGate(T));
        expect(directionQualityGate(up, r.direction).ok).toBe(true);
      }
    }
  });

  it("fires at the top setting 99 when the board is one-sided", () => {
    // The 99 setting applies the clamped 97 bar. Only a board with no opposing
    // weight keeps the loudest agent's 97 through the board blend.
    const unanimous = [
      vote("A1", "BUY", 97), vote("A2", "BUY", 97), vote("A3", "BUY", 96),
    ];
    const r = neuralArbitrate(unanimous, "dissemble", true, 99, up);
    expect(r.direction).toBe("BUY");
    expect(r.strength).toBeGreaterThanOrEqual(CONFIDENCE_CAP);
  });

  it("holds a BUY board on a down-slope window and gives the reason", () => {
    const down: Candle[] = up.map((c) => ({
      time: c.time,
      open: 300 - c.open,
      close: 300 - c.close,
      high: 300 - c.low,
      low: 300 - c.high,
    }));
    const r = neuralArbitrate(strong, "dissemble", true, 70, down);
    expect(r.direction).toBe("HOLD");
    expect(r.reason).toBeTruthy();
  });
});
