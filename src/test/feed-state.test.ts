// @vitest-environment jsdom
import { resolveFeedState } from "@/components/dashboard/shared";
import { describe, expect, it } from "vitest";

/**
 * Pure resolver tests for the market feed truth badge — no Convex backend,
 * no mocks. The badge is the honest source of what the terminal is trading,
 * driven by the account MODE + the real sync match:
 *   · SIMULATED FEED → demo mode, real demo balance NOT matched to a broker
 *                      (local demo only). NEVER shown outside demo mode.
 *   · DEMO FEED      → demo mode, real demo balance matched to a broker.
 *   · LIVE FEED      → live mode, real live balance matched to a broker.
 *   · LIVE FEED · UNSYNCED → live mode before the live balance is matched —
 *                      never a fake LIVE.
 */
describe("resolveFeedState", () => {
  it("shows SIMULATED FEED in demo mode when the demo balance is not matched — even with the live feed engaged", () => {
    const s = resolveFeedState({
      feedMode: "live",
      accountType: "demo",
      selectedAccount: { syncedAt: null },
    });
    expect(s.key).toBe("simulated");
    expect(s.label).toBe("SIMULATED FEED");
  });

  it("shows DEMO FEED in demo mode only when the demo balance is matched to the broker", () => {
    const s = resolveFeedState({
      feedMode: "simulated",
      accountType: "demo",
      selectedAccount: { syncedAt: Date.now() },
    });
    expect(s.key).toBe("demo");
    expect(s.label).toBe("DEMO FEED");
  });

  it("keeps DEMO FEED in demo mode when matched, regardless of the price source", () => {
    const s = resolveFeedState({
      feedMode: "live",
      accountType: "demo",
      selectedAccount: { syncedAt: Date.now() },
    });
    expect(s.key).toBe("demo");
    expect(s.label).toBe("DEMO FEED");
  });

  it("shows SIMULATED FEED in demo mode when no account exists yet", () => {
    const s = resolveFeedState({
      feedMode: "simulated",
      accountType: "demo",
      selectedAccount: null,
    });
    expect(s.key).toBe("simulated");
    expect(s.label).toBe("SIMULATED FEED");
  });

  it("shows LIVE FEED in live mode only when the live balance is matched and the real feed is on", () => {
    const s = resolveFeedState({
      feedMode: "live",
      accountType: "live",
      selectedAccount: { syncedAt: Date.now() },
    });
    expect(s.key).toBe("live");
    expect(s.label).toBe("LIVE FEED");
  });

  it("never fakes LIVE in live mode when the live balance is not matched yet", () => {
    const s = resolveFeedState({
      feedMode: "live",
      accountType: "live",
      selectedAccount: { syncedAt: null },
    });
    expect(s.key).toBe("liveUnmatched");
    expect(s.label).toBe("LIVE FEED · UNSYNCED");
  });

  it("labels a live account on the offline feed as UNSYNCED — never SIMULATED (demo-only) and never LIVE", () => {
    const s = resolveFeedState({
      feedMode: "simulated",
      accountType: "live",
      selectedAccount: { syncedAt: Date.now() },
    });
    expect(s.key).toBe("liveUnmatched");
    expect(s.label).toBe("LIVE FEED · UNSYNCED");
  });

  it("labels a live account with no match as UNSYNCED", () => {
    const s = resolveFeedState({
      feedMode: "simulated",
      accountType: "live",
      selectedAccount: null,
    });
    expect(s.key).toBe("liveUnmatched");
    expect(s.label).toBe("LIVE FEED · UNSYNCED");
  });
});
