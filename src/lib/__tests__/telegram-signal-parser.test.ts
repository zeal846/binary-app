import { describe, it, expect } from "vitest";
import {
  parseTelegramSignal,
  parseTelegramBatch,
  isSignalFresh,
  validateSignal,
} from "../telegram-signal-parser";

describe("Telegram NLP Signal Parser", () => {
  describe("parseTelegramSignal — direction detection", () => {
    it("parses a standard BUY signal", () => {
      const sig = parseTelegramSignal("🚨 GOLD OTC - BUY - 5 MIN - NOW! 🚨");
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
      expect(sig.timeframe).toBe("5 min");
      expect(sig.expirySeconds).toBe(300);
      expect(sig.confidence).toBeGreaterThanOrEqual(80);
      expect(sig.confidence).toBeGreaterThan(0);
    });

    it("parses a standard SELL signal", () => {
      const sig = parseTelegramSignal("📉 XAUUSD SELL 1M ⬇️");
      expect(sig.direction).toBe("SELL");
      expect(sig.asset).toBe("GOLD OTC");
      expect(sig.expirySeconds).toBe(60);
    });

    it("parses emoji-only direction: 🟢 = BUY", () => {
      const sig = parseTelegramSignal("🟢 GOLD OTC 3m");
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
      expect(sig.expirySeconds).toBe(180);
    });

    it("parses emoji-only direction: 🔴 = SELL", () => {
      const sig = parseTelegramSignal("🔴 EURUSD OTC 5m");
      expect(sig.direction).toBe("SELL");
      expect(sig.asset).toBe("EURUSD OTC");
    });

    it("parses conversational BUY text", () => {
      const sig = parseTelegramSignal(
        "Hey traders! Looking bullish on Gold, go long now! 🚀",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
    });

    it("parses bearish intent", () => {
      const sig = parseTelegramSignal("Bearish on BTC, short now 🔴📉");
      expect(sig.direction).toBe("SELL");
      expect(sig.asset).toBe("BTCUSD OTC");
    });

    it("returns HOLD when no direction is detected", () => {
      const sig = parseTelegramSignal("Gold OTC is active today");
      expect(sig.direction).toBe("HOLD");
      expect(sig.confidence).toBeLessThan(50);
    });

    it("handles tie between BUY and SELL as HOLD", () => {
      const sig = parseTelegramSignal("BUY or SELL? ⬆️⬇️");
      expect(sig.direction).toBe("HOLD");
    });
  });

  describe("parseTelegramSignal — asset detection", () => {
    it("detects GOLD OTC", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 1m");
      expect(sig.asset).toBe("GOLD OTC");
    });

    it("detects EURUSD OTC", () => {
      const sig = parseTelegramSignal("EURUSD OTC SELL 5m");
      expect(sig.asset).toBe("EURUSD OTC");
    });

    it("detects BTC via synonym", () => {
      const sig = parseTelegramSignal("Bitcoin CALL 10m");
      expect(sig.asset).toBe("BTCUSD OTC");
    });

    it("detects GBPUSD via spaced form", () => {
      const sig = parseTelegramSignal("GBP USD PUT 3m");
      expect(sig.asset).toBe("GBPUSD OTC");
    });

    it("returns null asset when unknown", () => {
      const sig = parseTelegramSignal("BUY 1m NOW");
      expect(sig.asset).toBeNull();
    });
  });

  describe("parseTelegramSignal — timeframe detection", () => {
    it("parses '5m'", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 5m");
      expect(sig.expirySeconds).toBe(300);
    });

    it("parses '1 min'", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 1 min");
      expect(sig.expirySeconds).toBe(60);
    });

    it("parses '10 minutes'", () => {
      const sig = parseTelegramSignal("GOLD OTC SELL 10 minutes");
      expect(sig.expirySeconds).toBe(600);
    });

    it("parses '30s'", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 30s");
      expect(sig.expirySeconds).toBe(30);
    });

    it("falls back to regex for '5 min'", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY signal, 5 min expiry");
      expect(sig.expirySeconds).toBe(300);
    });
  });

  describe("parseTelegramSignal — confidence calibration", () => {
    it("gives high confidence when direction + asset + timeframe all present", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 5m");
      expect(sig.confidence).toBeGreaterThanOrEqual(80);
    });

    it("gives moderate confidence for direction only", () => {
      const sig = parseTelegramSignal("BUY NOW!");
      expect(sig.confidence).toBeGreaterThanOrEqual(55);
      expect(sig.confidence).toBeLessThan(80);
    });

    it("gives strength boost when message includes strength percentage", () => {
      const sig = parseTelegramSignal(
        "GOLD OTC BUY 5m — strength: 92%",
      );
      expect(sig.confidence).toBeGreaterThanOrEqual(85);
    });
  });

  describe("parseTelegramBatch", () => {
    it("filters out HOLD signals", () => {
      const results = parseTelegramBatch([
        { text: "GOLD OTC BUY 1m" },
        { text: "Market is quiet today" },
        { text: "EURUSD SELL 5m" },
      ]);
      expect(results.length).toBe(2);
      expect(results.every((s) => s.direction !== "HOLD")).toBe(true);
    });
  });

  describe("isSignalFresh", () => {
    it("returns true for a recent signal", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 5m");
      expect(isSignalFresh(sig)).toBe(true);
    });

    it("returns false for a very old signal", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 1m");
      sig.parsedAt = Date.now() - 20 * 60_000; // 20 minutes ago
      expect(isSignalFresh(sig)).toBe(false);
    });
  });

  describe("validateSignal", () => {
    it("returns null for a valid signal", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY 5m");
      expect(validateSignal(sig)).toBeNull();
    });

    it("rejects HOLD direction", () => {
      const sig = parseTelegramSignal("just checking the market");
      expect(validateSignal(sig)).toBe("No actionable direction extracted");
    });

    it("rejects missing asset", () => {
      const sig = parseTelegramSignal("BUY 5m NOW");
      expect(validateSignal(sig)).toBe("No asset/pair identified in signal");
    });

    it("rejects missing timeframe", () => {
      const sig = parseTelegramSignal("GOLD OTC BUY NOW");
      expect(validateSignal(sig)).toBe("No timeframe/expiry found in signal");
    });

  });

  describe("format resilience — format shift handling", () => {
    it("handles emoji-heavy signal", () => {
      const sig = parseTelegramSignal(
        "🚨🚨🚨\n🟢🟢🟢\nGOLD OTC\n⬆️⬆️⬆️\n1 MIN\n🚀🚀🚀",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
      expect(sig.expirySeconds).toBe(60);
    });

    it("handles markdown-formatted signal", () => {
      const sig = parseTelegramSignal(
        "**GOLD OTC** — *BUY* — 5 MIN",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
    });

    it("handles HTML-formatted signal", () => {
      const sig = parseTelegramSignal(
        "<b>GOLD OTC</b> <i>CALL</i> 3m",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
    });

    it("handles natural language signal", () => {
      const sig = parseTelegramSignal(
        "We are seeing a strong bullish move on Gold, recommend going long for 5 minutes",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
    });

    it("handles mixed emoji and text", () => {
      const sig = parseTelegramSignal(
        "📈 Gold is looking strong! BUY CALL ⬆️ for 1m 🚀",
      );
      expect(sig.direction).toBe("BUY");
      expect(sig.asset).toBe("GOLD OTC");
    });
  });
});
