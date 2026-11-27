import { api } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * REAL support-agent tests — run against an actual in-memory Convex backend
 * (real schema, real function modules). The only stub is the HTTPS boundary:
 * `fetch` (the exact convention the repo's subscription tests use for the
 * mail transport) — the auth gate, gateway resolution, prompt construction
 * and answer plumbing all run for real.
 */

// A canned OpenAI-compatible chat completion from the gateway.
const GATEWAY_ANSWER =
  "Open the broker button in the top bar to switch between the seven connected brokers.";

function stubOpenRouter() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: GATEWAY_ANSWER } }],
      }),
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("supportAnswer (real backend)", () => {
  it("rejects unauthenticated callers server-side", async () => {
    const { t } = makeTestBackend();
    await expect(
      t.action(api.support.supportAnswer, { question: "help me" }),
    ).rejects.toThrow(/Not authenticated/);
  });

  it("reports cleanly when no AI gateway is configured", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    // Force both gateways off.
    vi.stubEnv("VLY_INTEGRATION_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const res = await harness.action(api.support.supportAnswer, {
      question: "help me",
    });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/No AI gateway configured/);
  });

  it("answers through the OpenRouter gateway for a signed-in user", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    vi.stubEnv("VLY_INTEGRATION_KEY", ""); // force the OpenRouter path
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    stubOpenRouter();

    const res = await harness.action(api.support.supportAnswer, {
      question: "Which brokers can I connect?",
    });
    expect(res.ok).toBe(true);
    expect(res.answer).toBe(GATEWAY_ANSWER);
    expect(res.gateway).toBe("openrouter");

    // The gateway received the question with the app-aware system prompt.
    const fetchMock = vi.mocked(fetch);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("openrouter.ai");
    const body = JSON.parse(String(init?.body));
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("BINARY AI");
    expect(body.messages[0].content).toContain("Gold OTC");
    expect(body.messages[1]).toEqual({ role: "user", content: "Which brokers can I connect?" });
  });

  it("returns a graceful error when the gateway transport fails", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    vi.stubEnv("VLY_INTEGRATION_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 429 })),
    );

    const res = await harness.action(api.support.supportAnswer, {
      question: "help",
    });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/429/);
  });

  it("rejects empty questions without calling the gateway", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    vi.stubEnv("VLY_INTEGRATION_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    stubOpenRouter();

    const res = await harness.action(api.support.supportAnswer, {
      question: "   ",
    });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/Ask a question/);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
});
