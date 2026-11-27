/**
 * Economic-news calendar with impact filtering.
 *
 * This is a deterministic demo calendar derived from the current UTC date
 * (NFP on the first Friday, FOMC minutes on the third Wednesday, CPI mid-month,
 * weekly claims, inventory reports, central-bank events). It is clearly
 * labelled as a simulation — a live feed (e.g. an FX news API) can replace
 * `getNewsForToday` without touching the filtering/halt logic.
 */

export type ImpactLevel = "high" | "medium" | "low";

export interface MarketNewsEvent {
  id: string;
  title: string;
  currency: string; // "USD" | "EUR" | "GBP" | "JPY" ...
  impact: ImpactLevel;
  at: number; // UTC epoch ms
  windowMin: number; // trading-halt window before/after the release (minutes)
}

export const IMPACT_RANK: Record<ImpactLevel, number> = { low: 0, medium: 1, high: 2 };

const HALT_WINDOW_MIN: Record<ImpactLevel, number> = { high: 25, medium: 12, low: 0 };

const weekdaysOnly = (d: Date) => {
  const dow = d.getUTCDay();
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 2);
  return d;
};

/** Nth weekday of the current UTC month (1 = first). */
const nthWeekday = (year: number, month: number, dow: number, nth: number) => {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (dow - first.getUTCDay() + 7) % 7;
  return 1 + offset + (nth - 1) * 7;
};

/** Deterministic daily calendar for the UTC day containing `ts`. */
export function getNewsForToday(ts: number): MarketNewsEvent[] {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const dow = d.getUTCDay();
  const at = (hour: number, minute = 0) => Date.UTC(y, m, day, hour, minute);

  const events: MarketNewsEvent[] = [];

  // US Non-Farm Payrolls — first Friday of the month, 12:30 UTC.
  if (dow === 5 && day === nthWeekday(y, m, 5, 1)) {
    events.push({ id: "nfp", title: "US Non-Farm Payrolls", currency: "USD", impact: "high", at: at(12, 30), windowMin: HALT_WINDOW_MIN.high });
  }

  // US CPI — mid-month (~13th, weekday only).
  const cpiDate = weekdaysOnly(new Date(Date.UTC(y, m, 13)));
  if (dow === cpiDate.getUTCDay() && day === cpiDate.getUTCDate()) {
    events.push({ id: "cpi", title: "US CPI (MoM)", currency: "USD", impact: "high", at: at(12, 30), windowMin: HALT_WINDOW_MIN.high });
  }

  // FOMC Minutes — third Wednesday of every month, 18:00 UTC.
  if (dow === 3 && day === nthWeekday(y, m, 3, 3)) {
    events.push({ id: "fomc-min", title: "FOMC Meeting Minutes", currency: "USD", impact: "high", at: at(18, 0), windowMin: HALT_WINDOW_MIN.high });
  }

  // ECB press conference — third Thursday, 12:15 UTC (EUR).
  if (dow === 4 && day === nthWeekday(y, m, 4, 3)) {
    events.push({ id: "ecb", title: "ECB Press Conference", currency: "EUR", impact: "high", at: at(12, 15), windowMin: HALT_WINDOW_MIN.high });
  }

  // BoJ rate decision — last Tuesday of the month, 03:00 UTC (JPY).
  const lastTuesday = new Date(Date.UTC(y, m + 1, 0));
  lastTuesday.setUTCDate(lastTuesday.getUTCDate() - ((lastTuesday.getUTCDay() + 7 - 2) % 7));
  if (dow === 2 && day === lastTuesday.getUTCDate()) {
    events.push({ id: "boj", title: "BoJ Interest Rate Decision", currency: "JPY", impact: "medium", at: at(3, 0), windowMin: HALT_WINDOW_MIN.medium });
  }

  // US Retail Sales — ~15th, weekday, 13:30 UTC.
  const rsDate = weekdaysOnly(new Date(Date.UTC(y, m, 15)));
  if (dow === rsDate.getUTCDay() && day === rsDate.getUTCDate()) {
    events.push({ id: "retail", title: "US Retail Sales (MoM)", currency: "USD", impact: "medium", at: at(13, 30), windowMin: HALT_WINDOW_MIN.medium });
  }

  // Weekly recurring, every applicable weekday.
  if (dow === 4) {
    events.push({ id: "claims", title: "US Initial Jobless Claims", currency: "USD", impact: "medium", at: at(12, 30), windowMin: HALT_WINDOW_MIN.medium });
  }
  if (dow === 3) {
    events.push({ id: "eia", title: "EIA Crude Oil Inventories", currency: "USD", impact: "medium", at: at(14, 30), windowMin: HALT_WINDOW_MIN.medium });
  }
  if (dow === 1) {
    events.push({ id: "ism", title: "ISM Manufacturing PMI", currency: "USD", impact: "medium", at: at(14, 0), windowMin: HALT_WINDOW_MIN.medium });
  }
  if (dow === 1 || dow === 5) {
    events.push({ id: "fed-talk", title: "Fed Officials Speech", currency: "USD", impact: "low", at: at(15, 30), windowMin: HALT_WINDOW_MIN.low });
  }

  return events.sort((a, b) => a.at - b.at);
}

/** Filter the calendar by max impact and/or currencies. */
export function filterNews(
  events: MarketNewsEvent[],
  opts?: { maxImpact?: ImpactLevel; currencies?: string[] },
): MarketNewsEvent[] {
  const maxRank = opts?.maxImpact ? IMPACT_RANK[opts.maxImpact] : 2;
  return events
    .filter(
      (e) =>
        IMPACT_RANK[e.impact] <= maxRank &&
        (!opts?.currencies || opts.currencies.includes(e.currency)),
    )
    .sort((a, b) => a.at - b.at);
}

/**
 * If a filtered event is inside its halt window around `ts`, trading should
 * stand by. Returns the closest such event or null.
 */
export function getHaltedByNews(
  events: MarketNewsEvent[],
  ts: number,
): MarketNewsEvent | null {
  let halt: MarketNewsEvent | null = null;
  let haltDist = Infinity;
  for (const e of events) {
    const dist = Math.abs(ts - e.at);
    if (dist <= e.windowMin * 60_000 && dist < haltDist) {
      halt = e;
      haltDist = dist;
    }
  }
  return halt;
}
