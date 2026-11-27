import { describe, expect, it } from "vitest";
import {
  SUPPORT_SUGGESTIONS,
  answerSupportQuery,
} from "@/lib/support-knowledge";

/**
 * The support agent's knowledge base — pure functions, zero mocks. Every test
 * proves the agent is trained on a real capability of the app and answers
 * accurately (topic matched + correct guidance in the reply).
 */
describe("BINARY AI support knowledge base", () => {
  it("answers broker questions with all seven connected brokers", () => {
    const a = answerSupportQuery("Which brokers can I connect?");
    expect(a.matched).toBe(true);
    expect(a.topicId).toBe("brokers");
    expect(a.answer).toContain("Pocket Option");
    expect(a.answer).toContain("Quotex");
    expect(a.answer).toContain("IQ Option");
    expect(a.answer).toContain("InstaForex");
    expect(a.answer).toContain("Exnova");
    expect(a.answer).toContain("Deriv");
    expect(a.answer).toContain("Headway");
  });

  it("answers demo/live balance questions with the real sync routes", () => {
    const a = answerSupportQuery("How do demo and live balances stay real?");
    expect(a.topicId).toBe("balances");
    expect(a.answer).toContain("Balance Bridge");
    expect(a.answer).toContain("/balance-sync");
    expect(a.answer).toContain("S");
  });

  it("answers trade-mode questions (auto vs manual, no martingale)", () => {
    const a = answerSupportQuery("What do auto and manual mode do?");
    expect(a.topicId).toBe("modes");
    expect(a.answer).toMatch(/AUTO mode/);
    expect(a.answer).toMatch(/MANUAL mode/);
    expect(a.answer).toContain("one trade at a time");
    expect(a.answer.toLowerCase()).toContain("martingale");
  });

  it("answers confidence-gate questions with the ≥90% standby behavior", () => {
    const a = answerSupportQuery("What is the confidence gate?");
    expect(a.topicId).toBe("confidence-gate");
    expect(a.answer).toContain("≥90%");
    expect(a.answer).toContain("standby");
    expect(a.answer).toContain("holds");
  });

  it("answers risk questions with the $1 minimum", () => {
    const a = answerSupportQuery("What is the minimum risk amount?");
    expect(a.topicId).toBe("risk");
    expect(a.answer).toContain("$1");
    expect(a.answer).toContain("fixed amount");
  });

  it("answers sound questions and points at the account menu toggle", () => {
    const a = answerSupportQuery("How do I turn sound off?");
    expect(a.topicId).toBe("sound");
    expect(a.answer).toContain("Sound off");
  });

  it("answers install questions with the PWA route", () => {
    const a = answerSupportQuery("How do I install the app?");
    expect(a.topicId).toBe("install");
    expect(a.answer.toLowerCase()).toContain("pwa");
    expect(a.answer).toContain("Add to Home Screen");
  });

  it("answers history / statistics / account-menu questions", () => {
    expect(answerSupportQuery("Show my trading history").topicId).toBe("history");
    expect(answerSupportQuery("Statistics page").topicId).toBe("statistics");
    expect(
      answerSupportQuery("Where do I sign out?").topicId,
    ).toBe("account-menu");
  });

  it("answers balance-bridge, trade-through and session-limit questions", () => {
    expect(answerSupportQuery("How do I pair the bridge token?").topicId).toBe(
      "bridge",
    );
    expect(
      answerSupportQuery("What is a routed ticket reminder?").topicId,
    ).toBe("trade-through");
    expect(answerSupportQuery("daily stop").topicId).toBe("session-limits");
  });

  it("answers live-brain questions naming the model ensemble", () => {
    const a = answerSupportQuery("Which AI agents are in the ensemble?");
    expect(a.topicId).toBe("live-brain");
    expect(a.answer).toContain("Claude");
    expect(a.answer).toContain("Gemini");
    expect(a.answer).toContain("DeepSeek");
  });

  it("matches case-insensitively and ignores punctuation", () => {
    const a = answerSupportQuery("WHAT IS THE MINIMUM RISK AMOUNT?");
    expect(a.matched).toBe(true);
    expect(a.topicId).toBe("risk");
  });

  it("falls back helpfully for questions outside its training", () => {
    const a = answerSupportQuery("tell me about the weather in space");
    expect(a.matched).toBe(false);
    expect(a.answer).toContain("I didn't find that in my training");
    // The fallback still teaches the user what the agent CAN do.
    expect(a.answer).toContain("Pocket Option");
    expect(a.answer).toContain("≥90%");
  });

  it("handles empty input with a prompt, not a crash", () => {
    const a = answerSupportQuery("   ");
    expect(a.matched).toBe(false);
    expect(a.answer.length).toBeGreaterThan(20);
  });

  it("exposes quick-start suggestion chips for the dialog", () => {
    expect(SUPPORT_SUGGESTIONS.length).toBeGreaterThanOrEqual(5);
    expect(SUPPORT_SUGGESTIONS[0]).toContain("brokers");
  });
});
