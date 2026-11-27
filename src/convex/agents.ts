"use node";

import { createVlyIntegrations } from "@vly-ai/integrations";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { api } from "./_generated/api";

/**
 * Live agent brain — real neural models through a configurable gateway.
 *
 * Gateways:
 *  - "vly": the built-in Vly AI gateway (VLY_INTEGRATION_KEY, auto-injected).
 *  - "openrouter": OpenRouter unified API (OPENROUTER_API_KEY), routed per
 *    vendor model slug.
 *  - "auto": picks the first configured gateway.
 *
 * Each model-mapped ensemble agent gets its own model read of the same Gold
 * OTC window. Unavailable models fall back down the chain and finally to the
 * heuristic vote supplied by the client (which includes the local QUINTET
 * confluence read), so the ensemble is always complete.
 */

type Vote = "BUY" | "SELL" | "HOLD";

interface AgentVote {
  name: string;
  vote: Vote;
  confidence: number;
}

/**
 * QUINTET methodology — the model must apply the SAME 5-indicator confluence
 * rule the local panel enforces (direction only on ≥3-of-5 agreement), so a
 * live QUINTET vote means the same thing as the heuristic one it can replace.
 */
const QUINTET_FOCUS =
  `Your read is the QUINTET confluence: weigh five indicators on the window — ` +
  `Moving Averages (trend), MACD (trend/momentum), Vortex (directional movement), ` +
  `Stochastic (momentum) and CCI (trend strength). Only output BUY or SELL when ` +
  `at least 3 of the 5 point the same way with the dominant weight; otherwise HOLD. `;

const SYSTEM = (name: string, expiry: string) =>
  `You are ${name}, an expert quantitative analyst for OTC binary options. ` +
  `You are one member of a 19-agent ensemble forecasting GOLD OTC for a ${expiry} expiry. ` +
  (name === "QUINTET" ? QUINTET_FOCUS : "") +
  `Read the recent candlestick window and give ONE directional verdict with a confidence 0-100. ` +
  `Never be contrarian for its own sake; HOLD when the window is ambiguous. ` +
  `Respond with STRICT JSON only, no markdown, no commentary: ` +
  `{"direction":"BUY"|"SELL"|"HOLD","confidence":<0-100>,"reason":"<12 words max>"}`;

// Vly gateway model preference order.
const VLY_MODEL_BY_AGENT: Record<string, string[]> = {
  CLAUDE: ["claude-3-5-sonnet-20241022", "claude-3-haiku", "gpt-4o-mini"],
  DEEPSEEK: ["deepseek-chat", "gpt-4o-mini"],
  CHATGPT: ["gpt-4o-mini", "gpt-4o"],
  CODEX: ["gpt-4o-mini", "gpt-4o"],
  VLY: ["gpt-4o-mini", "claude-3-haiku"],
  CURSOR: ["claude-3-haiku", "gpt-4o-mini"],
  DEVIN: ["gpt-4o", "gpt-4o-mini"],
  GEMINI: ["gemini-2.0-flash", "gemini-1.5-flash", "gpt-4o-mini"],
  GROK: ["grok-2", "grok-2-latest", "gpt-4o-mini"],
  LLAMA: ["llama-3.3-70b", "llama-3.1-8b", "gpt-4o-mini"],
  "GLM5.3": ["glm-4-plus", "glm-4-flash", "gpt-4o-mini"],
  "MIMO2.5": ["deepseek-chat", "mimo-2.5", "gpt-4o-mini"],
  "MUSE_SPARK1.2": ["muse-spark-1.2", "gpt-4o-mini", "claude-3-haiku"],
  SOLAR: ["solar-1-mini-chat", "solar-10.7b", "gpt-4o-mini"],
  LESSIE: ["lessie-7b", "gpt-4o-mini", "deepseek-chat"],
  QWEN: ["qwen-2.5-72b-instruct", "qwen-2.5-plus", "gpt-4o-mini"],
  MISTRAL: ["mistral-large-latest", "mistral-small-latest", "gpt-4o-mini"],
  QUINTET: ["gpt-4o", "gpt-4o-mini", "claude-3-5-sonnet-20241022"],
  NEURAL_NETWORK: ["gpt-4o", "gpt-4o-mini", "claude-3-5-sonnet-20241022"],
};

// OpenRouter gateway model preference order (vendor/model slugs).
const OR_MODEL_BY_AGENT: Record<string, string[]> = {
  CLAUDE: ["anthropic/claude-3.5-sonnet", "anthropic/claude-3.5-haiku", "openai/gpt-4o-mini"],
  DEEPSEEK: ["deepseek/deepseek-chat", "openai/gpt-4o-mini"],
  CHATGPT: ["openai/gpt-4o-mini", "openai/gpt-4o"],
  CODEX: ["openai/gpt-4o-mini", "openai/codex"],
  VLY: ["openai/gpt-4o-mini", "anthropic/claude-3.5-haiku"],
  CURSOR: ["anthropic/claude-3.5-haiku", "openai/gpt-4o-mini"],
  DEVIN: ["openai/gpt-4o", "openai/gpt-4o-mini"],
  GEMINI: ["google/gemini-2.0-flash", "google/gemini-1.5-flash", "openai/gpt-4o-mini"],
  GROK: ["x-ai/grok-2", "x-ai/grok-2-latest", "openai/gpt-4o-mini"],
  LLAMA: ["meta-llama/llama-3.3-70b-instruct", "meta-llama/llama-3.1-8b-instruct", "openai/gpt-4o-mini"],
  "GLM5.3": ["thudm/glm-4-plus", "thudm/glm-4-flash", "openai/gpt-4o-mini"],
  "MIMO2.5": ["deepseek/deepseek-chat", "openai/gpt-4o-mini"],
  "MUSE_SPARK1.2": ["openai/gpt-4o-mini", "anthropic/claude-3.5-haiku"],
  SOLAR: ["solar-ai/solar-1-mini-chat", "openai/gpt-4o-mini"],
  LESSIE: ["openai/gpt-4o-mini", "deepseek/deepseek-chat"],
  QWEN: ["qwen/qwen-2.5-72b-instruct", "qwen/qwen-plus", "openai/gpt-4o-mini"],
  MISTRAL: ["mistralai/mistral-large", "mistralai/mistral-small", "openai/gpt-4o-mini"],
  QUINTET: ["openai/gpt-4o", "openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
  NEURAL_NETWORK: ["openai/gpt-4o", "openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const isVote = (v: unknown): v is Vote =>
  v === "BUY" || v === "SELL" || v === "HOLD";

function parseVote(text: string): { direction: Vote; confidence: number } | null {
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!json) return null;
  try {
    const data = JSON.parse(json);
    if (!isVote(data.direction)) return null;
    const confidence = clamp(Number(data.confidence) || 0, 0, 100);
    return { direction: data.direction, confidence };
  } catch {
    return null;
  }
}

type ChatMessage = { role: "system" | "user"; content: string };

/** OpenRouter chat completion (OpenAI-compatible REST, no client package). */
async function openRouterComplete(
  model: string,
  messages: ChatMessage[],
): Promise<string> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
    },
    body: JSON.stringify({ model, messages, temperature: 0.2, max_tokens: 90 }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("Empty OpenRouter response");
  return content;
}

export const liveEnsemble = action({
  args: {
    // Compact candle window (open/high/low/close only) + the client's
    // heuristic votes used as fallbacks for agents whose model is offline.
    candles: v.array(
      v.object({
        open: v.number(),
        high: v.number(),
        low: v.number(),
        close: v.number(),
      }),
    ),
    heuristic: v.array(
      v.object({
        name: v.string(),
        vote: v.union(v.literal("BUY"), v.literal("SELL"), v.literal("HOLD")),
        confidence: v.number(),
      }),
    ),
    timeframe: v.string(),
    gateway: v.union(v.literal("auto"), v.literal("vly"), v.literal("openrouter")),
  },
  handler: async (ctx, { candles, heuristic, timeframe, gateway }) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) throw new Error("Not authenticated");

    if (candles.length < 8) {
      return { ok: false, error: "Not enough market data" };
    }

    // Resolve the gateway.
    let gw: "vly" | "openrouter" | null = null;
    if (gateway === "vly" && process.env.VLY_INTEGRATION_KEY) gw = "vly";
    else if (gateway === "openrouter" && process.env.OPENROUTER_API_KEY) gw = "openrouter";
    else if (gateway === "auto") {
      if (process.env.VLY_INTEGRATION_KEY) gw = "vly";
      else if (process.env.OPENROUTER_API_KEY) gw = "openrouter";
    }
    if (!gw) {
      const missing =
        gateway === "openrouter"
          ? "OPENROUTER_API_KEY not configured"
          : gateway === "vly"
            ? "VLY_INTEGRATION_KEY not configured"
            : "No AI gateway configured — add OPENROUTER_API_KEY";
      return { ok: false, error: missing };
    }

    const vly =
      gw === "vly"
        ? createVlyIntegrations({ deploymentToken: process.env.VLY_INTEGRATION_KEY! })
        : null;

    const complete = async (model: string, messages: ChatMessage[]): Promise<string> => {
      if (vly) {
        const res = await vly.ai.completion(
          { model, messages, temperature: 0.2, maxTokens: 90 },
          { timeout: 25_000, retries: 1 },
        );
        if (!res.success) throw new Error("Vly failure");
        const content = res.data?.choices?.[0]?.message?.content;
        if (typeof content !== "string") throw new Error("Empty Vly response");
        return content;
      }
      return openRouterComplete(model, messages);
    };

    const modelMap = gw === "openrouter" ? OR_MODEL_BY_AGENT : VLY_MODEL_BY_AGENT;

    const closes = candles.map((c) => c.close);
    const last = closes[closes.length - 1];
    const prev = closes[closes.length - 2] ?? last;
    const marketSummary = [
      `GOLD OTC · ${timeframe} expiry · last close ${last.toFixed(2)} (${((last - prev) / prev * 100).toFixed(2)}% vs prev)`,
      "Candles (O,H,L,C):",
      ...candles
        .slice(-20)
        .map(
          (c) =>
            `[${c.open.toFixed(2)}, ${c.high.toFixed(2)}, ${c.low.toFixed(2)}, ${c.close.toFixed(2)}]`,
        ),
    ].join("\n");

    const fallbackByAgent = new Map(heuristic.map((a) => [a.name, a]));

    const run = async (name: string): Promise<{ vote: AgentVote; live: boolean }> => {
      const fallback: AgentVote =
        fallbackByAgent.get(name) ?? { name, vote: "HOLD", confidence: 30 };
      const models = modelMap[name] ?? ["gpt-4o-mini"];
      for (const model of models) {
        try {
          const content = await complete(model, [
            { role: "system", content: SYSTEM(name, timeframe) },
            { role: "user", content: marketSummary },
          ]);
          const parsed = parseVote(content);
          if (!parsed) continue;
          return {
            vote: { name, vote: parsed.direction, confidence: parsed.confidence },
            live: true,
          };
        } catch {
          // try the next model in the chain
        }
      }
      return { vote: fallback, live: false };
    };

    const started = Date.now();
    const settled = await Promise.allSettled(
      Object.keys(modelMap).map((name) => run(name)),
    );

    const agents: AgentVote[] = [];
    const live: string[] = [];
    const failed: string[] = [];
    for (const s of settled) {
      if (s.status === "fulfilled") {
        agents.push(s.value.vote);
        if (s.value.live) live.push(s.value.vote.name);
        else failed.push(s.value.vote.name);
      }
    }

    return {
      ok: true,
      agents,
      live,
      failed,
      meta: {
        gateway: gw,
        elapsedMs: Date.now() - started,
        calls: agents.length,
        cached: false,
      },
    };
  },
});
