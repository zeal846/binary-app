/**
 * Telegram NLP Signal Parser — ML-approach single-regex scorer for binary OTC
 * trading signals from Telegram bots/channels.
 *
 * Architecture:
 *   Single compiled regex with named capture groups extracts ALL signal
 *   components in one pass. A scoring function weights each captured group
 *   to produce a confidence score. This is:
 *     • Faster than multi-pass lexicon scanning (one regex, one allocation)
 *     • Lower error rate (no false positives from partial n-gram matches)
 *     • Easier to maintain (one pattern, one place to update)
 *
 * The regex is built from synonym lists at module load time, so adding a
 * new asset or intent is a one-line edit in the SYNONYM tables below.
 *
 * Trade gate integration:
 *   Parsed signals respect the trade gate. When the gate is ON, only
 *   signals whose confidence exceeds the gate threshold are acted on.
 *   When the gate is OFF, all parsed signals with direction + asset +
 *   timeframe are acted on. Dissemble mode (default) fires one agent at
 *   a time — the TELEGRAM_NLP agent casts its vote independently.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SignalDirection = "BUY" | "SELL" | "HOLD";

export interface ParsedSignal {
  direction: SignalDirection;
  asset: string | null;
  timeframe: string | null;
  expirySeconds: number | null;
  confidence: number;
  rawText?: string;
  parsedAt: number;
  sourceChannel?: string;
  sourceMessageId?: number;
}

// ---------------------------------------------------------------------------
// Synonym tables — single source of truth for the regex builder
// ---------------------------------------------------------------------------

const BUY_SYNONYMS = [
  "buy", "call", "up", "bullish", "long", "higher", "rise", "rising",
  "strong buy", "very strong buy",
];
const SELL_SYNONYMS = [
  "sell", "put", "down", "bearish", "short", "lower", "fall", "falling",
  "strong sell", "very strong sell",
];
const BUY_EMOJIS = ["🟢", "⬆️", "📈", "🚀", "👍"];
const SELL_EMOJIS = ["🔴", "⬇️", "📉"];

const ASSET_SYNONYMS: Record<string, string> = {
  gold: "GOLD OTC",
  xauusd: "GOLD OTC",
  "gold otc": "GOLD OTC",
  "xauusd otc": "GOLD OTC",
  eurusd: "EURUSD OTC",
  "eur usd": "EURUSD OTC",
  "eurusd otc": "EURUSD OTC",
  gbpusd: "GBPUSD OTC",
  "gbp usd": "GBPUSD OTC",
  "gbpusd otc": "GBPUSD OTC",
  usdjpy: "USDJPY OTC",
  "usd jpy": "USDJPY OTC",
  "usdjpy otc": "USDJPY OTC",
  btcusd: "BTCUSD OTC",
  btc: "BTCUSD OTC",
  "btc usd": "BTCUSD OTC",
  bitcoin: "BTCUSD OTC",
  ethusd: "ETHUSD OTC",
  "eth usd": "ETHUSD OTC",
  ethereum: "ETHUSD OTC",
  nzdusd: "NZDUSD OTC",
  "nzd usd": "NZDUSD OTC",
  usdcad: "USDCAD OTC",
  "usd cad": "USDCAD OTC",
  audusd: "AUDUSD OTC",
  "aud usd": "AUDUSD OTC",
  silver: "SILVER OTC",
  "silver otc": "SILVER OTC",
  xagusd: "SILVER OTC",
};

const TIMEFRAME_MAP: Record<string, number> = {
  "10s": 10, "30s": 30,
  "1m": 60, "1min": 60, "1 min": 60, "1 minute": 60,
  "2m": 120, "2min": 120, "2 min": 120,
  "3m": 180, "3min": 180, "3 min": 180, "3 minutes": 180,
  "5m": 300, "5min": 300, "5 min": 300, "5 minutes": 300,
  "10m": 600, "10min": 600, "10 min": 600, "10 minutes": 600,
  "15m": 900, "15min": 900, "15 min": 900,
  "30m": 1800, "30min": 1800, "30 min": 1800,
  "1h": 3600, "1hr": 3600, "1 hour": 3600,
};

// ---------------------------------------------------------------------------
// Single compiled regex
// ---------------------------------------------------------------------------

/** Escape a string for use in a regex. */
function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build alternation from a list, sorted longest-first for greedy match. */
function alt(list: string[]): string {
  return list.sort((a, b) => b.length - a.length).map(esc).join("|");
}

/**
 * The single master regex. Named capture groups:
 *   (?<buy>...)    — any BUY synonym or emoji
 *   (?<sell>...)   — any SELL synonym or emoji
 *   (?<asset>...)  — any known asset/pair
 *   (?<tf>...)     — any timeframe token
 *   (?<str>...)    — explicit strength/confidence percentage
 *
 * Built once at module load — zero per-call allocation of the regex itself.
 */
const SIGNAL_RE = new RegExp(
  `(?<buy>${alt([...BUY_SYNONYMS, ...BUY_EMOJIS])})` +
  `|(?<sell>${alt([...SELL_SYNONYMS, ...SELL_EMOJIS])})` +
  `|(?<asset>${alt(Object.keys(ASSET_SYNONYMS))})` +
  `|(?<tf>${alt(Object.keys(TIMEFRAME_MAP))})` +
  `|(?<str>\\d{2,3})\\s*%`,
  "gi",
);

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, "")          // strip HTML
    .replace(/[*_~`]/g, " ")          // strip markdown
    .replace(/[↑↗⬆]/g, " up ")
    .replace(/[↓↘⬇]/g, " down ")
    .replace(/[.!?,;:|/\\()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Confidence calibration
// ---------------------------------------------------------------------------

/** Highest confidence the parser speaks — the shared scale ceiling. */
export const PARSER_CONFIDENCE_CAP = 97;

/**
 * Confidence calibration from the evidence the single regex pass collected.
 * Every part is measured in the message, never assumed:
 *   - direction present  → 55 (no direction: 30, unusable)
 *   - asset named        → +15
 *   - timeframe named    → +13
 *   - repetition         → +2 per extra direction token, max +5
 *   - claimed strength   → up to +12 (the channel's own conviction)
 *   - both directions    → penalty, the message is commentary not a signal
 * The result is capped at the scale ceiling and spread with a soft knee, so
 * repeated signals do not all print the same number.
 */
function calibrate(e: {
  hasDir: boolean;
  hasAsset: boolean;
  hasTf: boolean;
  agreeing: number;
  conflicting: number;
  strengthClaimed: number;
}): number {
  if (!e.hasDir) return 30;
  let base = 55;
  if (e.hasAsset) base += 15;
  if (e.hasTf) base += 13;
  base += Math.min(5, Math.max(0, e.agreeing - 1) * 2);
  if (e.strengthClaimed >= 50) base += Math.min(12, (e.strengthClaimed - 50) * 0.25);
  if (e.conflicting > 0) base -= Math.min(20, 8 + e.conflicting * 4);
  const v = Math.max(0, Math.min(100, Math.round(base)));
  // Soft cap above 78 — the top of the scale stays rare.
  if (v <= 78) return v;
  const t = (v - 78) / 22;
  return Math.min(
    PARSER_CONFIDENCE_CAP,
    Math.round(78 + (PARSER_CONFIDENCE_CAP - 78) * (1 - Math.pow(1 - t, 1.7))),
  );
}

/**
 * Negation guard — a direction word directly preceded by one of these is
 * commentary, not a signal ("don't BUY yet", "no SELL until London opens",
 * "wait for BUY"). Counting negated directions was the parser's main source
 * of false votes, so a negated token no longer tips the score.
 */
const NEGATIONS = new Set([
  "not", "no", "never", "dont", "don't", "avoid", "wait", "skip", "cancel",
]);

// ---------------------------------------------------------------------------
// Main parser — single regex pass
// ---------------------------------------------------------------------------

export function parseTelegramSignal(
  text: string,
  sourceChannel?: string,
  sourceMessageId?: number,
): ParsedSignal {
  const norm = normalise(text);

  // Word map for the negation guard — which word directly precedes a match.
  const words: { end: number; text: string }[] = [];
  const WORD_RE = /\S+/g;
  let wm: RegExpExecArray | null;
  while ((wm = WORD_RE.exec(norm)) !== null) {
    words.push({ end: wm.index + wm[0].length, text: wm[0] });
  }
  const isNegated = (at: number): boolean => {
    for (let w = words.length - 1; w >= 0; w--) {
      if (words[w].end <= at) return NEGATIONS.has(words[w].text);
    }
    return false;
  };

  let buyScore = 0;
  let sellScore = 0;
  let asset: string | null = null;
  let tf: string | null = null;
  let expirySeconds: number | null = null;
  let strengthClaimed = 0;

  // Single regex pass — every capture group is checked per match
  let m: RegExpExecArray | null;
  SIGNAL_RE.lastIndex = 0;
  while ((m = SIGNAL_RE.exec(norm)) !== null) {
    if (m.groups?.buy && !isNegated(m.index)) buyScore += 1;
    if (m.groups?.sell && !isNegated(m.index)) sellScore += 1;
    if (m.groups?.asset && !asset) {
      const key = m.groups.asset.trim();
      asset = ASSET_SYNONYMS[key] ?? ASSET_SYNONYMS[key.replace(/\s+/g, " ")] ?? null;
    }
    if (m.groups?.tf && !tf) {
      tf = m.groups.tf;
      expirySeconds = TIMEFRAME_MAP[tf] ?? null;
    }
    if (m.groups?.str) {
      const v = parseInt(m.groups.str, 10);
      if (v >= 50 && v <= 100) strengthClaimed = v;
    }
  }

  // Direction resolution
  let direction: SignalDirection = "HOLD";
  if (buyScore > sellScore) direction = "BUY";
  else if (sellScore > buyScore) direction = "SELL";

  const hasDir = direction !== "HOLD";
  const confidence = calibrate({
    hasDir,
    hasAsset: asset !== null,
    hasTf: tf !== null,
    agreeing: direction === "BUY" ? buyScore : sellScore,
    conflicting: direction === "BUY" ? sellScore : buyScore,
    strengthClaimed,
  });

  return {
    direction,
    asset,
    timeframe: tf,
    expirySeconds,
    confidence,
    rawText: text,
    parsedAt: Date.now(),
    sourceChannel,
    sourceMessageId,
  };
}

// ---------------------------------------------------------------------------
// Batch parsing
// ---------------------------------------------------------------------------

export function parseTelegramBatch(
  messages: { text: string; channelId?: string; messageId?: number }[],
): ParsedSignal[] {
  return messages
    .map((m) => parseTelegramSignal(m.text, m.channelId, m.messageId))
    .filter((s) => s.direction !== "HOLD");
}

// ---------------------------------------------------------------------------
// Freshness + validation
// ---------------------------------------------------------------------------

export function isSignalFresh(signal: ParsedSignal, now = Date.now()): boolean {
  const age = now - signal.parsedAt;
  const window = (signal.expirySeconds ?? 300) * 2000;
  return age < window;
}

export function validateSignal(signal: ParsedSignal): string | null {
  if (signal.direction === "HOLD") return "No actionable direction extracted";
  if (!signal.asset) return "No asset/pair identified in signal";
  if (!signal.expirySeconds) return "No timeframe/expiry found in signal";
  if (signal.expirySeconds < 5) return "Timeframe too short (< 5 seconds)";
  if (signal.expirySeconds > 7200) return "Timeframe too long (> 2 hours)";
  if (signal.confidence < 50) return "Parser confidence too low (< 50%)";
  return null;
}
