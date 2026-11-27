"use node";

import { createVlyIntegrations } from "@vly-ai/integrations";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { api } from "./_generated/api";

/**
 * BINARY AI support agent — the live-AI leg of the support dialog.
 *
 * The dialog answers instantly from the local knowledge base
 * (src/lib/support-knowledge.ts, free + deterministic); when a question
 * doesn't match, it asks this action — the same configurable gateway the
 * 10-agent ensemble uses:
 *   - "vly": the built-in Vly AI gateway (VLY_INTEGRATION_KEY, auto-injected).
 *   - "openrouter": OpenRouter unified API (OPENROUTER_API_KEY).
 * If neither key is configured the action reports that cleanly and the dialog
 * falls back to the knowledge base answer.
 */

type ChatMessage = { role: "system" | "user"; content: string };

const SYSTEM = [
  'You are "BINARY AI Support", the in-app support agent for the BINARY AI binary-options trading terminal. You know the ENTIRE app and answer only from it.',
  "Facts about the app you answer from:",
  "- Connects 7 brokers: Pocket Option, Quotex (qxbroker.io), IQ Option, InstaForex, Exnova, Deriv, Headway (hw.online). A broker dropdown next to the active broker switches instantly.",
  "- Trades ONE pair only: Gold OTC, across timeframes 10s / 30s / 1m / 3m / 5m / 10m.",
  "- Two execution modes: AUTO (non-physical calls) and MANUAL (automated physical clicks on BUY/SELL), one trade at a time. Fixed risk, NO martingale.",
  "- Demo and live balances are tracked in real time per broker; binary brokers expose no balance API, so the ledger auto-tracks settlement and a Balance Bridge token lets web/mobile clients push the true broker balance to /balance-sync; press S to re-anchor.",
  "- The 10-Agent Neural Consensus (Claude, DeepSeek, ChatGPT, Codex, Vly, Cursor, Devin, Gemini, Grok, Llama) must clear the Confidence Consensus Guide (default >=90%) before the machine trades; below the gate it stays on standby, and it holds setups likely to fail (payout guard, dissent cap, volatility spike).",
  "- Minimum risk amount is $1, can be raised to any higher value; adaptive risk only ever shrinks the stake in volatile markets.",
  "- The account menu (circle button, top right) holds AI settings, Deposit, Withdraw, Open broker, Trading history, Statistics, Sound on/off, Install the app, Support and Sign out.",
  "- Unconfirmed trade-through tickets (routed to the broker cabinet) trigger per-broker email reminders after a configurable delay; route audit lives on Analytics.",
  "Be concise (under 140 words), friendly, and actionable. If the question is outside the app, say you only help with the terminal.",
].join("\n");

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
    body: JSON.stringify({ model, messages, temperature: 0.3, max_tokens: 400 }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("Empty OpenRouter response");
  return content;
}

export const supportAnswer = action({
  args: {
    question: v.string(),
  },
  handler: async (ctx, { question }) => {
    const user = await ctx.runQuery(api.users.currentUser);
    if (!user) throw new Error("Not authenticated");
    const q = question.trim();
    if (!q) return { ok: false, error: "Ask a question first." };

    // Resolve the gateway — vly first (auto-injected), then OpenRouter.
    let gw: "vly" | "openrouter" | null = null;
    if (process.env.VLY_INTEGRATION_KEY) gw = "vly";
    else if (process.env.OPENROUTER_API_KEY) gw = "openrouter";
    if (!gw) {
      return {
        ok: false,
        error: "No AI gateway configured — the knowledge base answered instead.",
      };
    }

    try {
      let content: string;
      if (gw === "vly") {
        const vly = createVlyIntegrations({
          deploymentToken: process.env.VLY_INTEGRATION_KEY!,
        });
        const res = await vly.ai.completion(
          { model: "gpt-4o-mini", messages: [SYSTEM, `User: ${q}`].map(
            (content, i) =>
              ({ role: i === 0 ? "system" : "user", content }) as ChatMessage,
          ), temperature: 0.3, maxTokens: 400 },
          { timeout: 25_000, retries: 1 },
        );
        if (!res.success) throw new Error("Vly failure");
        const c = res.data?.choices?.[0]?.message?.content;
        if (typeof c !== "string") throw new Error("Empty Vly response");
        content = c;
      } else {
        content = await openRouterComplete("openai/gpt-4o-mini", [
          { role: "system", content: SYSTEM },
          { role: "user", content: q },
        ]);
      }
      const answer = content.trim();
      if (!answer) return { ok: false, error: "The agent returned an empty answer." };
      return { ok: true, answer, gateway: gw };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "AI agent unavailable.",
      };
    }
  },
});
