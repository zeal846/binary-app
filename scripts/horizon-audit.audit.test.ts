// On-demand audit: does the app's verdict make money as a real trade?
//
// Run: npm run audit:horizon
//
// SCORING — payout only. The app settles a binary trade at ONE quote with an
// 85% payout, so the retail spread is already inside that quote. Charging a
// second spread to every trade double-counted the cost and pushed the win rate
// toward the break-even line for no reason. A trade now wins when the signed
// move is positive and loses otherwise (a flat close is a loss):
//
//   EV per unit staked = wins * 0.85 - losses
//   break-even win rate = 1 / (1 + 0.85) = 54.1%
//
// The spread still matters for the BAND GUARD: a move that lands inside the
// spread is the trade the broker keeps. The guard skips windows whose normal
// candle (median range of the 60-bar window) cannot clear a multiple of the
// spread, so the machine does not trade a market too quiet to pay the edge.
//
// Entry styles:
//   direct   – enter at the verdict close (what the app does)
//   wait1    – enter one candle later
//   flip     – take the opposite side
//   pullback – limit order 0.5 x the trigger candle's range back against the
//              side; cancel if the price does not come back in 5 candles
//
// Every table is split in-sample (first 4/7 of the range) and out-of-sample
// (the rest), so a style that only worked in the first part is visible. The
// best in-sample cell is then replayed out of sample.
//
// One caution: the 1m Yahoo feed for EUR/USD, GBP/USD, AUD/USD and NZD/USD is
// flat (open = high = low = close on ~100% of bars). Pullback needs the 5m block.
import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market";
import { effectiveTradeGate, neuralArbitrate, runEnsemble } from "@/lib/signal-engine";

const FEEDS: Array<[string, string, number]> = [
  // symbol, label, typical retail spread in pips (guard reference only)
  ["EURUSD=X", "EUR/USD", 0.7],
  ["GBPUSD=X", "GBP/USD", 1.0],
  ["USDJPY=X", "USD/JPY", 0.8],
  ["EURJPY=X", "EUR/JPY", 1.0],
  ["GBPJPY=X", "GBP/JPY", 1.5],
  ["AUDUSD=X", "AUD/USD", 0.9],
  ["USDCAD=X", "USD/CAD", 1.2],
  ["USDCHF=X", "USD/CHF", 1.2],
];

const BLOCKS = [
  { key: "5m", interval: "5m", range: "60d", window: 60, step: 3, expiries: [1, 2, 3], inSampleDays: 40, candleSeconds: 300 },
  { key: "1m", interval: "1m", range: "7d", window: 60, step: 5, expiries: [1, 3, 5, 10], inSampleDays: 4, candleSeconds: 60 },
];

/**
 * Guard families. The 3x rule passed only ~5% of FX windows, so the audit
 * scores the neighbours as well: a lower multiple, the pair's OWN quiet level
 * (recent normal candle vs its 240-bar median), and an expiry-aware floor —
 * the expected move over the whole expiry (typical x sqrt(expiry / candle))
 * against the spread. The expiry floor is the fair test: a 5-minute ticket has
 * more time to clear the spread than a single 1-minute candle.
 */
type Guard = {
  key: string;
  /** Normal candle must clear this many spreads. */
  spreadMult?: number;
  /** Trigger candle must clear this many normal candles. */
  bigMult?: number;
  /** Recent normal candle must hold this share of its own 240-bar median. */
  relativeMult?: number;
  /** Expected move over the expiry must clear this many spreads. */
  expiryMult?: number;
  /** Cap the spread floor at this share of the pair's own 240-bar median. */
  capLongMult?: number;
  /** Quiet-window override: a trigger candle this many times the normal
   *  candle lets the window through even when the spread floor holds it. */
  orBigMult?: number;
};

const GUARDS: Guard[] = [
  { key: "band off" },
  { key: "typical>=0.5xspread", spreadMult: 0.5 },
  { key: "typical>=1xspread", spreadMult: 1 },
  { key: "typical>=1.5xspread", spreadMult: 1.5 },
  { key: "typical>=2xspread", spreadMult: 2 },
  { key: "typical>=2.5xspread", spreadMult: 2.5 },
  { key: "typical>=3xspread", spreadMult: 3 },
  { key: "trigger>=1.5xtypical", bigMult: 1.5 },
  { key: "recent>=0.75xlong", relativeMult: 0.75 },
  { key: "expiry>=1xspread", expiryMult: 1 },
  { key: "expiry>=1.5xspread", expiryMult: 1.5 },
  // The FX-starvation fix candidates: a 1-pip pair whose own normal candle is
  // ~1.2 pips can never clear a 3-pip floor, so the guard freeze those pairs
  // out. These families cap the floor at the pair's own normal level.
  { key: "min(3xspread,1xlong)", spreadMult: 3, capLongMult: 1 },
  { key: "min(3xspread,1.5xlong)", spreadMult: 3, capLongMult: 1.5 },
  { key: "min(3xspread,2xlong)", spreadMult: 3, capLongMult: 2 },
  // The starvation fix: a quiet window may still trade on a real impulse
  // candle (the trigger is 1.5x / 2x the normal candle).
  { key: "3xspread|trigger>=1.5xtypical", spreadMult: 3, orBigMult: 1.5 },
  { key: "3xspread|trigger>=2xtypical", spreadMult: 3, orBigMult: 2 },
];

/** Does a window pass one guard family for one expiry? */
function guardPass(
  g: Guard,
  p: {
    typical: number;
    triggerRange: number;
    long: number;
    expirySec: number;
    candleSeconds: number;
    spread: number;
  },
): boolean {
  if (g.spreadMult != null || g.capLongMult != null) {
    let floor = g.spreadMult != null ? g.spreadMult * p.spread : 0;
    if (g.capLongMult != null && p.long > 0) {
      floor = g.spreadMult != null ? Math.min(floor, g.capLongMult * p.long) : g.capLongMult * p.long;
    }
    const bySpread = p.typical >= floor;
    const byTrigger =
      g.orBigMult != null && p.typical > 0 && p.triggerRange >= g.orBigMult * p.typical;
    if (!(bySpread || byTrigger)) return false;
  }
  if (g.bigMult != null && !(p.triggerRange >= g.bigMult * p.typical)) return false;
  if (g.relativeMult != null) {
    if (!(p.long > 0)) return false;
    if (!(p.typical >= g.relativeMult * p.long)) return false;
  }
  if (g.expiryMult != null) {
    const expected = p.typical * Math.sqrt(p.expirySec / p.candleSeconds);
    if (!(expected >= g.expiryMult * p.spread)) return false;
  }
  return true;
}

const GATE = 90;
const PULLBACK_FRACTION = 0.5;
const PULLBACK_WAIT = 5;
const PAYOUT = 0.85;
const BREAK_EVEN = 1 / (1 + PAYOUT);
const DAY_MS = 86_400_000;
const REPORTED = ["direct", "wait1", "flip", `pullback${PULLBACK_FRACTION}`];

// A tie is a flat close (a loss on a binary ticket). `inside` counts moves
// smaller than the spread — not scored apart, but the guard's target.
type Cell = { n: number; wins: number; ties: number; inside: number };
const empty = (): Cell => ({ n: 0, wins: 0, ties: 0, inside: 0 });
const addTo = (a: Cell, b: Cell) => {
  a.n += b.n; a.wins += b.wins; a.ties += b.ties; a.inside += b.inside;
};

type Mode = { key: string; delay: number; flip: boolean; pullback?: number };
const MODES: Mode[] = [
  { key: "direct", delay: 0, flip: false },
  { key: "wait1", delay: 1, flip: false },
  { key: "flip", delay: 0, flip: true },
  { key: "flip+wait1", delay: 1, flip: true },
  { key: `pullback${PULLBACK_FRACTION}`, delay: 0, flip: false, pullback: PULLBACK_FRACTION },
];

const winRate = (c: Cell) => c.wins / Math.max(1, c.n);
const insideShare = (c: Cell) => c.inside / Math.max(1, c.n);
/** Expected value per unit staked under payout-only scoring. */
const ev = (c: Cell) => (c.wins * PAYOUT - (c.n - c.wins)) / Math.max(1, c.n);
const p1 = (x: number) => (Number.isNaN(x) ? "  —  " : `${(x * 100).toFixed(1)}%`);

async function fetchCandles(symbol: string, interval: string, range: string): Promise<Candle[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  const json = (await res.json()) as {
    chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<Record<string, Array<number | null>>> } }> };
  };
  const r = json.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const q = r?.indicators?.quote?.[0] ?? {};
  const out: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    out.push({ time: ts[i] * 1000, open: o, high: h, low: l, close: c });
  }
  return out;
}

/** Score one verdict in one mode at one expiry. Returns a one-trade cell. */
function score(candles: Candle[], end: number, side: "BUY" | "SELL", mode: Mode, h: number, spread: number): Cell | null {
  if (mode.pullback != null) {
    const trigger = candles[end - 1];
    const range = trigger.high - trigger.low;
    if (!(range > 0)) return null;
    const level = side === "BUY" ? trigger.close - mode.pullback * range : trigger.close + mode.pullback * range;
    for (let i = end; i < Math.min(end + PULLBACK_WAIT, candles.length); i++) {
      const hit = side === "BUY" ? candles[i].low <= level : candles[i].high >= level;
      if (!hit) continue;
      if (i + h >= candles.length) return null;
      return cell(side, candles[i + h].close - level, spread);
    }
    return null;
  }
  const entryIndex = end + mode.delay - 1;
  const exitIndex = entryIndex + h;
  if (entryIndex < 0 || exitIndex >= candles.length) return null;
  return cell(side, candles[exitIndex].close - candles[entryIndex].close, spread);
}

function cell(side: "BUY" | "SELL", move: number, spread: number): Cell {
  const signed = side === "BUY" ? move : -move;
  return {
    n: 1,
    wins: signed > 0 ? 1 : 0,
    ties: signed === 0 ? 1 : 0,
    inside: Math.abs(move) <= spread ? 1 : 0,
  };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
};

type Tally = Map<string, Map<number, Cell>>;
const bump = (t: Tally, mode: string, h: number, c: Cell) => {
  const perMode = t.get(mode) ?? new Map<number, Cell>();
  t.set(mode, perMode);
  const mine = perMode.get(h) ?? empty();
  addTo(mine, c);
  perMode.set(h, mine);
};

describe("horizon audit", () => {
  it("scores payout only and measures the band guards", async () => {
    const lines: string[] = [];
    let totalVerdicts = 0;

    for (const block of BLOCKS) {
      const pools = new Map<
        string,
        { in: Tally; out: Tally; seen: number; passedH: Map<number, number> }
      >();
      for (const g of GUARDS) {
        pools.set(g.key, { in: new Map(), out: new Map(), seen: 0, passedH: new Map() });
      }
      let blockVerdicts = 0;

      for (const [symbol, label, spreadPips] of FEEDS) {
        let candles: Candle[] = [];
        try {
          candles = await fetchCandles(symbol, block.interval, block.range);
        } catch (err) {
          lines.push(`${block.key} ${label}: fetch failed (${(err as Error).message})`);
          continue;
        }
        const pip = symbol.includes("JPY") ? 0.01 : 0.0001;
        const spread = spreadPips * pip;
        const flatShare = candles.filter((c) => !(c.high > c.low)).length / Math.max(1, candles.length);
        const splitTime = candles[0].time + block.inSampleDays * DAY_MS;
        const need = Math.max(...block.expiries) + PULLBACK_WAIT + block.window;

        for (let end = block.window; end + need < candles.length; end += block.step) {
          const win = candles.slice(end - block.window, end);
          const r = neuralArbitrate(runEnsemble(win), "dissemble", true, 50, win);
          if (r.direction === "HOLD") continue;
          if (r.strength < effectiveTradeGate(GATE)) continue;
          blockVerdicts++;
          const split = candles[end - 1].time < splitTime ? "in" : "out";
          const direct = r.direction as "BUY" | "SELL";
          const triggerRange = candles[end - 1].high - candles[end - 1].low;
          const typical = median(win.map((c) => c.high - c.low));
          // The pair's own normal level — the reference for the relative guard.
          const long = median(
            candles.slice(Math.max(0, end - 240), end).map((c) => c.high - c.low),
          );

          for (const guard of GUARDS) {
            const pool = pools.get(guard.key)!;
            pool.seen++;
            for (const h of block.expiries) {
              const passes = guardPass(guard, {
                typical,
                triggerRange,
                long,
                expirySec: h * block.candleSeconds,
                candleSeconds: block.candleSeconds,
                spread,
              });
              if (!passes) continue;
              pool.passedH.set(h, (pool.passedH.get(h) ?? 0) + 1);
              for (const mode of MODES) {
                if (mode.pullback != null && flatShare > 0.5) continue; // no price path in these bars
                const side = mode.flip ? (direct === "BUY" ? "SELL" : "BUY") : direct;
                const c = score(candles, end, side, mode, h, spread);
                if (c) bump(pool[split], mode.key, h, c);
              }
            }
          }
        }
      }
      totalVerdicts += blockVerdicts;
      lines.push(`${block.key}: ${blockVerdicts} verdicts at gate ${GATE}, scored on payout only`);

      for (const guard of GUARDS) {
        const pool = pools.get(guard.key)!;
        // Payout-only invariant: direct and flip are the exact two sides, so
        // their wins plus the shared flat closes add up to every trade.
        for (const split of ["in", "out"] as const) {
          for (const h of block.expiries) {
            const d = pool[split].get("direct")?.get(h);
            const f = pool[split].get("flip")?.get(h);
            if (d && f) {
              expect(f.n).toBe(d.n);
              expect(f.ties).toBe(d.ties);
              expect(d.wins + f.wins + d.ties).toBe(d.n);
            }
          }
        }
        const passShare = (h: number) => (pool.passedH.get(h) ?? 0) / Math.max(1, pool.seen);
        for (const split of ["in", "out"] as const) {
          lines.push("");
          lines.push(
            `${block.key} ${guard.key} (passes ${block.expiries
              .map((h) => p1(passShare(h)))
              .join(" / ")}) ` +
              `${split === "in" ? "IN-SAMPLE" : "OUT-OF-SAMPLE"} ` +
              `(win / EV per unit / inside-spread share)`,
          );
          lines.push(
            "mode".padEnd(12) +
              block.expiries.map((h) => (block.key === "5m" ? `${h * 5}min` : `${h * 60}s`).padStart(24)).join(""),
          );
          for (const mode of REPORTED) {
            const row = block.expiries.map((h) => {
              const c = pool[split].get(mode)?.get(h);
              if (!c || c.n < 30) return "        — n<30".padStart(24);
              return `${p1(winRate(c))} ${(ev(c) >= 0 ? "+" : "") + (ev(c) * 100).toFixed(1)}% ${p1(insideShare(c))}`.padStart(24);
            });
            lines.push(mode.padEnd(12) + row.join(""));
          }
        }
        // Best cell by expected value on the in-sample days, then the same
        // cell on the days it never saw.
        let best: { mode: string; h: number; ev: number } | null = null;
        for (const mode of MODES) {
          for (const h of block.expiries) {
            const c = pool.in.get(mode.key)?.get(h);
            if (!c || c.n < 50) continue;
            if (!best || ev(c) > best.ev) best = { mode: mode.key, h, ev: ev(c) };
          }
        }
        if (best) {
          const oos = pool.out.get(best.mode)?.get(best.h);
          lines.push(
            `${block.key} ${guard.key} best in-sample ${best.mode} ${best.h} bars EV ${(best.ev * 100).toFixed(1)}% ` +
              `-> out ${oos ? `${(ev(oos) * 100).toFixed(1)}% (n ${oos.n})` : "no trades"}`,
          );
        }
      }
      lines.push("");
    }

    lines.push(
      `verdicts ${totalVerdicts}; payout-only break-even win rate = ${(BREAK_EVEN * 100).toFixed(1)}% ` +
        `at 85% payout; inside-spread share is shown but not scored apart`,
    );
    console.log(`\n${lines.join("\n")}\n`);
    expect(totalVerdicts).toBeGreaterThan(500);
  });
});
