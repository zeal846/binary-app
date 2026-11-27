import {
  CONFIDENCE_GUIDE,
  DEFAULT_SETTINGS,
  clampHistoryModeFilter,
  clampMaxDissent,
  clampMaxDissentMap,
  clampPlaybackSpeed,
  clampToConfidenceGuide,
  confidenceContextKey,
  resolveConfidenceGate,
  resolveMaxDissent,
} from "@/convex/lib/constants";
import { describe, expect, it } from "vitest";

/**
 * Pure resolution tests for the Confidence Consensus Guide memory — the
 * (broker, timeframe) context keying and the resolution order the terminal
 * uses to restore a gate on broker/timeframe switches.
 */
describe("Confidence guide context resolution", () => {
  it("builds the composite broker:timeframe context key", () => {
    expect(confidenceContextKey("pocketoption", "30s")).toBe(
      "pocketoption:30s",
    );
    expect(confidenceContextKey("quotex", "1m")).toBe("quotex:1m");
  });

  it("per-context memory wins over the broker default", () => {
    expect(
      resolveConfidenceGate(
        "pocketoption",
        "30s",
        { pocketoption: 90 },
        { "pocketoption:30s": 75 },
      ),
    ).toBe(75);
  });

  it("falls back to the broker default when the context has no entry", () => {
    expect(
      resolveConfidenceGate(
        "pocketoption",
        "1m",
        { pocketoption: 80 },
        { "pocketoption:30s": 75 },
      ),
    ).toBe(80);
  });

  it("falls back to the global default when the broker has no entry", () => {
    expect(
      resolveConfidenceGate(
        "quotex",
        "30s",
        { pocketoption: 75 },
        { "pocketoption:30s": 75 },
      ),
    ).toBe(DEFAULT_SETTINGS.confidenceGate);
  });

  it("snaps off-guide values to the nearest level in every position", () => {
    expect(
      resolveConfidenceGate(
        "pocketoption",
        "30s",
        { pocketoption: 77 },
        {},
      ),
    ).toBe(clampToConfidenceGuide(77));
    expect(
      resolveConfidenceGate(
        "pocketoption",
        "30s",
        {},
        { "pocketoption:30s": 88 },
      ),
    ).toBe(clampToConfidenceGuide(88));
  });

  it("a custom fallback is honored when no memory exists", () => {
    expect(resolveConfidenceGate("quotex", "10s", {}, {}, 85)).toBe(85);
  });

  it("the guide exposes the selectable levels in order", () => {
    expect([...CONFIDENCE_GUIDE]).toEqual([50, 55, 60, 65, 70, 75, 80, 85, 90]);
  });

  it("clamps playback speed to the supported levels (0.5 | 1 | 2)", () => {
    expect(clampPlaybackSpeed(2)).toBe(2);
    expect(clampPlaybackSpeed(1)).toBe(1);
    expect(clampPlaybackSpeed(0.5)).toBe(0.5);
    expect(clampPlaybackSpeed(1.6)).toBe(2);
    expect(clampPlaybackSpeed(0.7)).toBe(0.5);
    expect(clampPlaybackSpeed(5)).toBe(2);
  });

  it("clamps history-mode filters to the supported set", () => {
    expect(clampHistoryModeFilter("all")).toBe("all");
    expect(clampHistoryModeFilter("auto")).toBe("auto");
    expect(clampHistoryModeFilter("manual")).toBe("manual");
    expect(clampHistoryModeFilter("bogus")).toBe("all");
    expect(clampHistoryModeFilter("")).toBe("all");
  });

  it("clamps the dissent guard to a sane band", () => {
    expect(clampMaxDissent(40)).toBe(40);
    expect(clampMaxDissent(25)).toBe(25);
    // out-of-band values snap into the 5–95% band
    expect(clampMaxDissent(0)).toBe(5);
    expect(clampMaxDissent(120)).toBe(95);
    expect(clampMaxDissent(40.4)).toBe(40);
    // non-finite values fall back to the default
    expect(clampMaxDissent(Number.NaN)).toBe(DEFAULT_SETTINGS.maxDissent);
  });

  it("resolves the dissent cap per broker and per context", () => {
    const byBroker = { pocketoption: 30 };
    const byTf = { "pocketoption:30s": 20, "quotex:1m": 60 };
    // Context memory wins over the broker default.
    expect(resolveMaxDissent("pocketoption", "30s", byBroker, byTf)).toBe(20);
    // Broker default applies when no context memory exists.
    expect(resolveMaxDissent("pocketoption", "1m", byBroker, byTf)).toBe(30);
    // Fallback when neither has a memory.
    expect(resolveMaxDissent("quotex", "3m", byBroker, byTf)).toBe(
      DEFAULT_SETTINGS.maxDissent,
    );
    // Explicit context beats the broker key.
    expect(resolveMaxDissent("quotex", "1m", byBroker, byTf)).toBe(60);
  });

  it("clamps every value in a dissent-memory map", () => {
    const clamped = clampMaxDissentMap({ pocketoption: 120, quotex: 0 });
    expect(clamped.pocketoption).toBe(95);
    expect(clamped.quotex).toBe(5);
  });
});
