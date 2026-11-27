import { TRADE_PAIR } from "./constants";

// -------------------------------------------------------------------
// Formatting helpers
// -------------------------------------------------------------------

const fmtPct = (n: number) => `${Math.round(n)}%`;
const fmtUsd = (n: number) =>
  `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const pad = (s: string | number, w: number) => String(s).padEnd(w);

const pad48 = (s: string) => {
  const lines = s.split("\n");
  return lines.map((l) => {
    const visibleLen = l.replace(/\x1b\[[0-9;]*m/g, "").length;
    return l + " ".repeat(Math.max(0, 48 - visibleLen));
  }).join("\n");
};

const utcHm = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
};

function fmtClock(ts: number): string {
  return new Date(ts).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function kv(key: string, value: string, color?: string): string {
  const c = color ? ` color:${color}` : "";
  return `<p style="margin:0 0 4px;font-size:11px"><span style="color:#9ca3af">${esc(key)}:</span><span style="font-weight:600;${c}">${esc(value)}</span></p>`;
}

function clamp(hi: number, lo: number, n: number): number {
  return Math.round(Math.min(hi, Math.max(lo, n)));
}

/** Escape HTML so report fields can never break the email markup. */
const esc = (s: string | number) =>
  String(s).replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );

/** Shared email shell — every dashboard render is one of these. */
function emailShell(subject: string, blocks: string[], pair?: string): string {
  const pairLabel = pair ?? TRADE_PAIR;
  return [
    "<div style=\"font-family:ui-sans-serif,system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:14px;background:#0b0e14;color:#e5e7eb\">",
    `<h2 style="margin:0 0 4px;font-size:17px;letter-spacing:.08em;color:#fbbf24">${esc(subject)}</h2>`,
    `<p style="margin:0 0 14px;font-size:11px;color:#9ca3af">BINARY AI · ${esc(pairLabel)} binary terminal · real-time alert</p>`,
    ...blocks,
    `<p style="margin:14px 0 0;font-size:10px;color:#6b7280;border-top:1px solid #1f2937;padding-top:10px">BINARY AI terminal — no martingale · one trade at a time · ${esc(pairLabel)}</p>`,
    "</div>",
  ].join("");
}

function pill(label: string, color: string): string {
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.06em;background:${color}22;color:${color};border:1px solid ${color}44">${esc(label)}</span>`;
}

// ---------------------------------------------------------------------------
// 1) BINARY AI TRADE OUTCOME REPORT
// ---------------------------------------------------------------------------

export interface TradeOutcomeInput {
  broker: string;
  brokerLabel: string;
  accountType: "demo" | "live";
  direction: "BUY" | "SELL";
  mode?: "auto" | "manual";
  status: "win" | "loss";
  amount: number;
  payoutPct: number;
  confidence: number;
  result: number;
  openedAt: number;
  closedAt: number;
  /** The trade pair (e.g. "Gold OTC", "EUR/USD OTC"). */
  pair: string;
  /** Session stats since the window start (real settled trades). */
  sessionStats: {
    count: number;
    wins: number;
    losses: number;
    net: number;
    winRate: number;
  };
}

export function buildTradeOutcomeReport(
  i: TradeOutcomeInput,
): { subject: string; body: string; html: string } {
  const instrument = `${i.pair} [${i.brokerLabel}]`;
  const subject = `BINARY AI TRADE OUTCOME REPORT — ${instrument} · ${i.direction} · ${i.status.toUpperCase()}`;
  const sign = i.result >= 0 ? "+" : "-";
  const s = i.sessionStats;

  const body = [
    "╔══════════════════════════════════════════════╗",
    "║   BINARY AI TRADE OUTCOME REPORT             ║",
    "╠══════════════════════════════════════════════╣",
    `║ Asset instrument : ${instrument.padEnd(29)} ║`,
    `║ Account          : ${(i.accountType.toUpperCase() + " · " + i.brokerLabel).padEnd(29)} ║`,
    `║ Trade mode       : ${(i.mode ?? "auto").toUpperCase().padEnd(29)} ║`,
    `║ Signal vector    : ${i.direction.padEnd(29)} ║`,
    `║ Outcome status   : ${i.status.toUpperCase().padEnd(29)} ║`,
    `║ Risk amount      : $${i.amount.toFixed(2)}`.padEnd(48) + " ║",
    `║ Payout           : ${fmtPct(i.payoutPct)}`.padEnd(48) + " ║",
    `║ AI confidence    : ${fmtPct(i.confidence)}`.padEnd(48) + " ║",
    `║ Net result       : ${sign}$${Math.abs(round2(i.result)).toFixed(2)}`.padEnd(48) + " ║",
    `║ Opened           : ${fmtClock(i.openedAt)}`.padEnd(48) + " ║",
    `║ Settled          : ${fmtClock(i.closedAt)}`.padEnd(48) + " ║",
    "╠══════════════════════════════════════════════╣",
    "║   HISTORICAL SESSION STATS (window)          ║",
    `║ Trades           : ${s.count}`.padEnd(48) + " ║",
    `║ Wins / Losses    : ${s.wins} / ${s.losses}`.padEnd(48) + " ║",
    `║ Win rate         : ${fmtPct(s.winRate)}`.padEnd(48) + " ║",
    `║ Session P&L      : ${fmtUsd(s.net)}`.padEnd(48) + " ║",
    "╚══════════════════════════════════════════════╝",
  ].join("\n");

  const html = emailShell(subject, [
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;margin-bottom:12px;background:#111827">${kv("Asset instrument", `${i.pair} [${i.brokerLabel}]`, "#fbbf24")}${kv("Account", `${i.accountType} · ${i.brokerLabel}`)}${kv("Trade mode", (i.mode ?? "auto").toUpperCase())}${kv("Signal vector", i.direction, i.direction === "BUY" ? "#34d399" : "#f87171")}${kv("Outcome status", i.status.toUpperCase(), i.status === "win" ? "#34d399" : "#f87171")}${kv("Risk amount", `$${i.amount.toFixed(2)}`)}${kv("Payout", fmtPct(i.payoutPct))}${kv("AI confidence", fmtPct(i.confidence))}${kv("Net result", fmtUsd(i.result), i.result >= 0 ? "#34d399" : "#f87171")}${kv("Opened", fmtClock(i.openedAt))}${kv("Settled", fmtClock(i.closedAt))}</div>`,
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;background:#111827"><p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#fbbf24">HISTORICAL SESSION STATS</p>${kv("Trades settled", String(s.count))}${kv("Wins / Losses", `${s.wins} / ${s.losses}`)}${kv("Win rate", fmtPct(s.winRate), s.winRate >= 60 ? "#34d399" : "#f87171")}${kv("Session P&L", fmtUsd(s.net), s.net >= 0 ? "#34d399" : "#f87171")}</div>`,
  ], i.pair);

  return { subject, body, html };
}

// ---------------------------------------------------------------------------
// 2) BINARY AI MARKET SESSION UPDATE
// ---------------------------------------------------------------------------

export interface NewsEventLike {
  title: string;
  currency: string;
  impact: "high" | "medium" | "low";
  at: number;
  windowMin: number;
}

export interface SessionUpdateInput {
  now: number;
  active: {
    id: string;
    name: string;
    abbrev: string;
    region: string;
    openUTC: number;
    closeUTC: number;
    progress: number;
  }[];
  next: { name: string; abbrev: string; ms: number };
  newsEvents: NewsEventLike[];
  /** The operator's real news-filter toggle (persisted, not assumed). */
  newsFilterEnabled: boolean;
  haltedBy: NewsEventLike | null;
  /** The operator's real session-gate toggle + the sessions it includes. */
  sessionsGateEnabled?: boolean;
  enabledSessions?: string[];
  analytics: {
    count: number;
    wins: number;
    losses: number;
    winRate: number;
    net: number;
  };
}

export function buildSessionUpdate(input: SessionUpdateInput, pair?: string): {
  subject: string;
  body: string;
  html: string;
} {
  const pairLabel = pair ?? TRADE_PAIR;
  const subject = `BINARY AI SESSION UPDATE — ${pairLabel} · ${input.active.map((s) => s.abbrev).join("+") || "none"}`;
  const s = input.analytics;
  const body = [
    "╔══════════════════════════════════════════════╗",
    "║   BINARY AI SESSION UPDATE                   ║",
    "╠══════════════════════════════════════════════╣",
    `║ Pair              : ${pairLabel.padEnd(29)} ║`,
    `║ Active sessions   : ${input.active.map((s) => s.abbrev).join(", ") || "none"}`.padEnd(48) + " ║",
    `║ Next session      : ${input.next.name} in ${input.next.ms > 60_000 ? Math.round(input.next.ms / 60_000) + "m" : Math.round(input.next.ms / 1000) + "s"}`.padEnd(48) + " ║",
    `║ News filter       : ${input.newsFilterEnabled ? "ON" : "OFF"}`.padEnd(48) + " ║",
    `║ Session gate      : ${
      input.sessionsGateEnabled
        ? `ON — ${(input.enabledSessions ?? []).join(", ") || "all"}`
        : "OFF"
    }`.padEnd(48) + " ║",
    `║ Session halt      : ${input.haltedBy ? input.haltedBy.title : "none"}`.padEnd(48) + " ║",
    "╠══════════════════════════════════════════════╣",
    "║   SESSION PERFORMANCE                        ║",
    `║ Trades           : ${s.count}`.padEnd(48) + " ║",
    `║ Wins / Losses    : ${s.wins} / ${s.losses}`.padEnd(48) + " ║",
    `║ Win rate         : ${fmtPct(s.winRate)}`.padEnd(48) + " ║",
    `║ Session P&L      : ${fmtUsd(s.net)}`.padEnd(48) + " ║",
    "╚══════════════════════════════════════════════╝",
  ].join("\n");

  const html = emailShell(subject, [
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;margin-bottom:12px;background:#111827">${kv("Pair", pairLabel, "#fbbf24")}${kv("Active sessions", input.active.map((s) => `${s.name} (${s.abbrev})`).join(", ") || "none")}${kv("Next session", `${input.next.name} in ${input.next.ms > 60_000 ? Math.round(input.next.ms / 60_000) + "m" : Math.round(input.next.ms / 1000) + "s"}`)}${kv("News filter", input.newsFilterEnabled ? "ON" : "OFF")}${kv("Session gate", input.sessionsGateEnabled ? `ON — ${(input.enabledSessions ?? []).join(", ") || "all"}` : "OFF")}${kv("Session halt", input.haltedBy ? `${input.haltedBy.title} (${input.haltedBy.impact.toUpperCase()})` : "none")}</div>`,
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;background:#111827"><p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#fbbf24">SESSION PERFORMANCE</p>${kv("Trades settled", String(s.count))}${kv("Wins / Losses", `${s.wins} / ${s.losses}`)}${kv("Win rate", fmtPct(s.winRate), s.winRate >= 60 ? "#34d399" : "#f87171")}${kv("Session P&L", fmtUsd(s.net), s.net >= 0 ? "#34d399" : "#f87171")}</div>`,
  ], pair);

  return { subject, body, html };
}

// ---------------------------------------------------------------------------
// 3) BINARY AI MARKET SCORE
// ---------------------------------------------------------------------------

export interface MarketScoreDimension {
  key: string;
  label: string;
  value: number;
  source: string;
}

export interface MarketScoreInput {
  pair: string;
  timeframe: string;
  now: number;
  /** Latest persisted signal-cycle consensus (0-100), or null before any. */
  latestConfidence: number | null;
  /** Mean consensus across the counted cycles (0-100), or null. */
  consensusAvg: number | null;
  /** Share of counted cycles leaning BUY (0-100). */
  buyShare: number;
  /** Share of counted cycles leaning SELL (0-100). */
  sellShare: number;
  /** Mean dissent across the counted cycles (0-100), or null. */
  dissentAvg: number | null;
  /** Latest persisted volatility ratio (1 = baseline), or null. */
  volatilityRatio: number | null;
  /** How many real analysis cycles were counted. */
  cycles: number;
  /** Adverse news pressure near now (0-100) from the real calendar. */
  newsImpact: number;
  /** Session liquidity quality (0-100) from real session windows. */
  sessionLiquidity: number;
  /** Settled win rate today (0-100), or null when no settled trades yet. */
  winRate: number | null;
  /** Real live gold price (XAU/USD) when the feed was reachable, else null. */
  goldPrice: number | null;
  /** Real recent gold move % (positive = up), else null. */
  goldDeltaPct: number | null;
  /** Largest single-agent conviction swing in the latest cycle (0-100), or null. */
  maxAgentConviction: number | null;
  /** Max dissent penalty in the latest cycle (0-100), or null. */
  maxDissent: number | null;
  /** How agent votes split: { buyShare, sellShare } from persisted signals. */
  agentVoteSplit: { buyShare: number; sellShare: number } | null;
  /** Where the value actually comes from — never hidden. */
  source: string;
}

export interface MarketScoreResult {
  pair: string;
  timeframe: string;
  at: number;
  overall: number;
  dimensions: MarketScoreDimension[];
}

const avg = (nums: number[]) =>
  nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;

/** Market score — 0-100 per dimension and a weighted overall, all derived from
 * REAL signals only. */
export function computeMarketScore(i: MarketScoreInput): MarketScoreResult {
  const sentiment = i.consensusAvg != null ? clamp(100, 0, i.consensusAvg) : 50;
  const confidence = i.latestConfidence != null ? clamp(100, 0, i.latestConfidence) : 50;

  // Trend — buy/sell split from the real ensemble lean.
  const trend = i.agentVoteSplit
    ? clamp(100, 0, i.agentVoteSplit.buyShare)
    : clamp(100, 0, 50 + (i.buyShare - i.sellShare) / 2);

  // News pressure (inverted: low impact = high score).
  const news = clamp(100, 0, 100 - i.newsImpact);

  // Liquidity (from real session windows).
  const liquidity = clamp(100, 0, i.sessionLiquidity);

  // Volatility stability (1 = baseline = 100 score; >1.5 = penalty).
  const volStability = clamp(100, 0, 100 - Math.abs((i.volatilityRatio ?? 1) - 1) * 60);

  // Whales (single-agent conviction proxy — binary brokers expose no order book).
  const whales = i.maxAgentConviction != null ? clamp(100, 0, i.maxAgentConviction) : 50;

  // Volume proxy — gold delta% when available, else ensemble lean.
  const volume = i.goldDeltaPct != null
    ? clamp(100, 0, 50 + i.goldDeltaPct * 5)
    : i.agentVoteSplit ? clamp(100, 0, Math.abs(i.agentVoteSplit.buyShare - i.agentVoteSplit.sellShare) + 30) : 50;

  // Order flow proxy — same source, different label.
  const orderFlow = volume;

  // Dissent penalty (high dissent = risk).
  // TRUE risk score (higher = riskier): dissent level + live volatility
  // deviation + news pressure, averaged. The overall score weights its
  // INVERSE so better conditions still raise the overall.
  const dissentLevel = i.dissentAvg != null ? clamp(100, 0, i.dissentAvg) : 30;
  const volRisk = clamp(100, 0, Math.abs((i.volatilityRatio ?? 1) - 1) * 100);
  const risk = clamp(100, 0, (dissentLevel + volRisk + (i.newsImpact ?? 0)) / 3);

  // Weighted overall: sentiment 20%, confidence 15%, trend 15%, news 10%,
  // liquidity 10%, volStability 10%, whales 5%, volume 5%, safety 10%
  // (safety = 100 − true risk, so rising risk lowers the overall).
  const overall = Math.round(
    sentiment * 0.20 +
    confidence * 0.15 +
    trend * 0.15 +
    news * 0.10 +
    liquidity * 0.10 +
    volStability * 0.10 +
    whales * 0.05 +
    volume * 0.05 +
    (100 - risk) * 0.10,
  );

  const dimensions: MarketScoreDimension[] = [
    { key: "whales", label: "Whales", value: whales, source: i.maxAgentConviction != null ? "agent conviction proxy (no broker depth feed)" : "no agent swing recorded" },
    { key: "volume", label: "Volume", value: volume, source: i.goldDeltaPct != null ? `${i.cycles} real cycles + live gold move ${i.goldDeltaPct.toFixed(2)}%` : `${i.cycles} real analysis cycles` },
    { key: "liquidity", label: "Liquidity", value: liquidity, source: "session windows (London+NY overlap = deep window)" },
    { key: "orderFlow", label: "Order flow", value: orderFlow, source: i.goldDeltaPct != null ? `live gold tick ${i.goldDeltaPct >= 0 ? "▲" : "▼"} ${Math.abs(i.goldDeltaPct).toFixed(2)}%` : "ensemble lean (live tick unreachable)" },
    { key: "sentiment", label: "Sentiment", value: sentiment, source: i.consensusAvg != null ? `mean consensus of ${i.cycles} cycles` : "no cycles yet" },
    { key: "confidence", label: "Confidence", value: confidence, source: i.latestConfidence != null ? "latest AI consensus" : "no signal yet" },
    { key: "risk", label: "Risk", value: risk, source: `dissent level ${i.dissentAvg != null ? fmtPct(i.dissentAvg) : "n/a"} + volatility deviation + news pressure (higher = riskier)` },
  ];

  return {
    pair: i.pair,
    timeframe: i.timeframe,
    at: i.now,
    overall,
    dimensions,
  };
}

export function buildMarketScoreReport(
  score: MarketScoreResult,
  extras: { goldPrice: number | null; winRate: number | null; connectedBrokers: number },
): { subject: string; body: string; html: string } {
  const subject = `BINARY AI MARKET SCORE — ${score.pair} · ${score.timeframe} · ${score.overall}/100`;
  const dim = (key: string) => score.dimensions.find((d) => d.key === key)!;

  const body = [
    "╔══════════════════════════════════════════════╗",
    "║   BINARY AI MARKET SCORE                     ║",
    "╠══════════════════════════════════════════════╣",
    `║ Trade pair      : ${score.pair.padEnd(29)} ║`,
    `║ Timeframe       : ${score.timeframe.padEnd(29)} ║`,
    `║ OVERALL SCORE   : ${String(score.overall).padStart(3)}/100`.padEnd(48) + " ║",
    "╠══════════════════════════════════════════════╣",
    ...score.dimensions.map(
      (d) => `║ ${d.label.padEnd(14)} : ${String(d.value).padStart(3)}/100`.padEnd(48) + " ║",
    ),
    "╠══════════════════════════════════════════════╣",
    `║ Live price      : ${extras.goldPrice != null ? `$${extras.goldPrice.toFixed(2)}` : "feed unreachable"}`.padEnd(48) + " ║",
    `║ Win rate (today): ${extras.winRate != null ? fmtPct(extras.winRate) : "no settled trades"}`.padEnd(48) + " ║",
    `║ Synced brokers  : ${extras.connectedBrokers}`.padEnd(48) + " ║",
    "╚══════════════════════════════════════════════╝",
  ].join("\n");

  const html = emailShell(subject, [
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;margin-bottom:12px;background:#111827">${kv("Trade pair", score.pair, "#fbbf24")}${kv("Timeframe", score.timeframe)}${kv("Overall score", `${score.overall}/100`, score.overall >= 75 ? "#34d399" : score.overall >= 55 ? "#fbbf24" : "#f87171")}</div>`,
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;background:#111827"><p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#fbbf24">SCORE DIMENSIONS (0-100)</p>${score.dimensions.map((d) => kv(`${d.label} (${d.source})`, `${d.value}/100`, d.key === "risk" ? (d.value <= 35 ? "#34d399" : d.value <= 55 ? "#fbbf24" : "#f87171") : d.value >= 75 ? "#34d399" : d.value >= 55 ? "#fbbf24" : "#f87171")).join("")}</div>`,
  ], score.pair);

  return { subject, body, html };
}

// ---------------------------------------------------------------------------
// 4) BINARY AI STANDBY HOLD (guard held a would-be trade — machine stands by)
// ---------------------------------------------------------------------------

export type HoldReason = "payout" | "dissent" | "spike" | "booster";

export const HOLD_REASON_LABEL: Record<HoldReason, string> = {
  payout: "Payout guard",
  dissent: "Dissent guard",
  spike: "Volatility spike guard",
  booster: "Win-Rate Booster",
};

export interface StandbyHoldInput {
  /** Which real guard held the entry. */
  reason: HoldReason;
  direction: "BUY" | "SELL";
  consensus: number;
  payout: number;
  minPayout: number;
  /** Agent-weight share opposing the winning direction (0-100). */
  dissent: number;
  /** Live volatility ratio at the hold. */
  volatility: number;
  at: number;
  /** The trade pair being analyzed. */
  pair: string;
  /** Real session stats since the window start. */
  sessionStats: {
    count: number;
    wins: number;
    losses: number;
    winRate: number;
    net: number;
  };
}

export function buildStandbyHoldReport(
  i: StandbyHoldInput,
): { subject: string; body: string; html: string } {
  const reasonLabel = HOLD_REASON_LABEL[i.reason];
  const subject = `BINARY AI STANDBY HOLD — ${i.pair} · ${reasonLabel.toUpperCase()} · ${i.direction} · ${fmtPct(i.consensus)} consensus`;
  const s = i.sessionStats;

  const body = [
    "╔══════════════════════════════════════════════╗",
    "║   BINARY AI STANDBY HOLD                     ║",
    "╠══════════════════════════════════════════════╣",
    `║ Trade pair      : ${i.pair.padEnd(29)} ║`,
    `║ Hold reason     : ${reasonLabel.padEnd(29)} ║`,
    `║ Signal vector   : ${i.direction.padEnd(29)} ║`,
    `║ AI consensus    : ${fmtPct(i.consensus)}`.padEnd(48) + " ║",
    `║ Payout offered  : ${fmtPct(i.payout)} vs guard ${fmtPct(i.minPayout)}`.padEnd(48) + " ║",
    `║ Board dissent   : ${fmtPct(i.dissent)}`.padEnd(48) + " ║",
    `║ Live volatility : ${i.volatility.toFixed(2)}×`.padEnd(48) + " ║",
    `║ Held at         : ${fmtClock(i.at)}`.padEnd(48) + " ║",
    "╠══════════════════════════════════════════════╣",
    "║   MACHINE IS ON STANDBY — NO TRADE PLACED    ║",
    "╠══════════════════════════════════════════════╣",
    `║ Session trades  : ${s.count}`.padEnd(48) + " ║",
    `║ Wins / Losses   : ${s.wins} / ${s.losses}`.padEnd(48) + " ║",
    `║ Win rate        : ${fmtPct(s.winRate)}`.padEnd(48) + " ║",
    `║ Session P&L     : ${fmtUsd(s.net)}`.padEnd(48) + " ║",
    "╚══════════════════════════════════════════════╝",
  ].join("\n");

  const html = emailShell(subject, [
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;margin-bottom:12px;background:#111827"><p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#fbbf24">HOLD DETAILS</p>${kv("Trade pair", i.pair, "#fbbf24")}${kv("Hold reason", reasonLabel, "#fbbf24")}${kv("Signal vector", i.direction, i.direction === "BUY" ? "#34d399" : "#f87171")}${kv("AI consensus", fmtPct(i.consensus))}${kv("Payout offered", `${fmtPct(i.payout)} vs guard ${fmtPct(i.minPayout)}`, i.payout < i.minPayout ? "#f87171" : "#fbbf24")}${kv("Board dissent", fmtPct(i.dissent), i.dissent >= 50 ? "#f87171" : "#fbbf24")}${kv("Live volatility", `${i.volatility.toFixed(2)}×`, i.volatility >= 1.4 ? "#f87171" : "#fbbf24")}${kv("Held at", fmtClock(i.at))}</div>`,
    `<div style="border:1px solid #1f2937;border-radius:10px;padding:12px;background:#111827"><p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:.08em;color:#fbbf24">STANDBY — NO TRADE PLACED</p>${kv("Session trades", String(s.count))}${kv("Wins / Losses", `${s.wins} / ${s.losses}`)}${kv("Win rate", fmtPct(s.winRate), s.winRate >= 60 ? "#34d399" : "#f87171")}${kv("Session P&L", fmtUsd(s.net), s.net >= 0 ? "#34d399" : "#f87171")}</div>`,
  ], i.pair);

  return { subject, body, html };
}

export { avg, clamp };
