/**
 * Global FX/gold market sessions (UTC windows).
 * Sydney and Tokyo overlap London briefly; London and New York form the
 * high-liquidity window that suits OTC binary setups best.
 */

export type SessionId = "sydney" | "tokyo" | "london" | "newyork";

export interface MarketSession {
  id: SessionId;
  name: string;
  abbrev: string;
  region: string;
  openUTC: number; // opening hour (0-23, UTC)
  closeUTC: number; // closing hour (0-23, UTC; may wrap past midnight)
  durationH: number; // hours per day
}

export const MARKET_SESSIONS: MarketSession[] = [
  { id: "sydney", name: "Sydney", abbrev: "SYD", region: "APAC", openUTC: 21, closeUTC: 6, durationH: 9 },
  { id: "tokyo", name: "Tokyo", abbrev: "TYO", region: "APAC", openUTC: 0, closeUTC: 9, durationH: 9 },
  { id: "london", name: "London", abbrev: "LON", region: "EUR", openUTC: 7, closeUTC: 16, durationH: 9 },
  { id: "newyork", name: "New York", abbrev: "NY", region: "US", openUTC: 12, closeUTC: 21, durationH: 9 },
];

const utcHour = (ts: number) =>
  new Date(ts).getUTCHours() + new Date(ts).getUTCMinutes() / 60;

/** Is this session open at the given timestamp (UTC)? */
export function isSessionOpen(s: MarketSession, ts: number): boolean {
  const h = utcHour(ts);
  if (s.openUTC < s.closeUTC) return h >= s.openUTC && h < s.closeUTC;
  return h >= s.openUTC || h < s.closeUTC; // wraps past midnight (Sydney)
}

/**
 * Live session state — "open" (green), "closing" / "opening" (AMBER — the
 * transition window where liquidity shifts and the machine watches closely),
 * or "closed". Opening/closing are measured against the session's own daily
 * window (wrap-aware for sessions like Sydney that cross midnight).
 */
export type SessionState = "open" | "opening" | "closing" | "closed";

const TRANSITION_WINDOW_MIN = 30;

export function sessionState(s: MarketSession, ts: number): SessionState {
  const d = new Date(ts);
  const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
  const openMin = s.openUTC * 60;
  const spanMin =
    (((s.closeUTC - s.openUTC + 24) % 24) || 24) * 60;
  // Latest open instant at-or-before now (wrap-aware).
  let openInstant = openMin;
  while (openInstant > nowMin) openInstant -= 1440;
  const closeInstant = openInstant + spanMin;
  if (nowMin < closeInstant) {
    return closeInstant - nowMin <= TRANSITION_WINDOW_MIN ? "closing" : "open";
  }
  const minutesToOpen = openInstant + 1440 - nowMin;
  return minutesToOpen <= TRANSITION_WINDOW_MIN ? "opening" : "closed";
}

export function getActiveSessionIds(ts: number): string[] {
  return MARKET_SESSIONS.filter((s) => isSessionOpen(s, ts)).map((s) => s.id);
}

/** 0..1 — how far the session has run through its daily window. */
export function sessionProgress(s: MarketSession, ts: number): number {
  const h = utcHour(ts);
  let span = s.closeUTC - s.openUTC;
  if (span <= 0) span += 24;
  let pos = h - s.openUTC;
  if (pos < 0) pos += 24;
  return Math.max(0, Math.min(1, pos / span));
}

/** Time until the next session opens, and which session that is. */
export function nextSessionOpenIn(ts: number): { session: MarketSession; ms: number } {
  const h = utcHour(ts);
  let best = MARKET_SESSIONS[0];
  let bestMs = Infinity;
  for (const s of MARKET_SESSIONS) {
    let openH = s.openUTC;
    if (openH <= h) openH += 24;
    const ms = (openH - h) * 3_600_000;
    if (ms < bestMs) {
      bestMs = ms;
      best = s;
    }
  }
  return { session: best, ms: bestMs };
}

export function sessionById(id: string): MarketSession {
  return MARKET_SESSIONS.find((s) => s.id === id) ?? MARKET_SESSIONS[2];
}
