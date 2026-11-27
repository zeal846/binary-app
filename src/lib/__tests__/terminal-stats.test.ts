import { describe, expect, it } from "vitest";
import {
  computeAllTimeWinRate,
  computeGuardSavings,
  computeOrdersToday,
  computePnlToday,
  getStartOfToday,
  round2,
  sessionPnlByBroker,
  sessionPnlLine,
} from "@/lib/terminal-stats";

const trade = (
  status: string,
  openedAt: number,
  result: number,
): { status: string; openedAt: number; result: number } => ({
  status,
  openedAt,
  result,
});

describe("terminal-stats", () => {
  it("round2 rounds to cents", () => {
    expect(round2(10.005)).toBe(10.01);
    expect(round2(1.234)).toBe(1.23);
    expect(round2(-2.345)).toBe(-2.35);
  });

  it("getStartOfToday returns local midnight", () => {
    const midnight = getStartOfToday();
    const d = new Date(midnight);
    expect(d.getHours()).toBe(0);
    expect(d.getMinutes()).toBe(0);
    expect(d.getSeconds()).toBe(0);
    expect(midnight).toBeLessThanOrEqual(Date.now());
  });

  it("computeOrdersToday counts only trades at/after the window start", () => {
    const since = 1_000_000;
    const trades = [
      trade("win", since - 1, 10),
      trade("loss", since, -5),
      trade("win", since + 500, 10),
    ];
    expect(computeOrdersToday(trades, since)).toBe(2);
  });

  it("computePnlToday summarizes settled trades in the window", () => {
    const since = 1_000_000;
    const trades = [
      trade("win", since + 1, 10),
      trade("loss", since + 2, -5),
      trade("win", since + 3, 10),
      trade("open", since + 4, 0), // excluded
      trade("loss", since - 10, -99), // before window
    ];
    expect(computePnlToday(trades, since)).toEqual({
      count: 3,
      wins: 2,
      losses: 1,
      net: 15,
      winRate: (2 / 3) * 100, // same expression as computePnlToday
    });
  });

  it("computePnlToday is zero-safe with no trades", () => {
    expect(computePnlToday([], 0)).toEqual({
      count: 0,
      wins: 0,
      losses: 0,
      net: 0,
      winRate: 0,
    });
  });

  it("computeAllTimeWinRate ignores open trades", () => {
    const trades = [
      trade("win", 1, 10),
      trade("loss", 2, -5),
      trade("open", 3, 0),
    ];
    expect(computeAllTimeWinRate(trades)).toBe(50);
  });

  it("computeGuardSavings estimates avoided losses from the win rate", () => {
    const trades = [
      trade("win", 1, 10),
      trade("win", 2, 10),
      trade("loss", 3, -5), // 66.67% win rate
    ];
    const guards = [{ at: 1 }, { at: 2 }, { at: 3 }]; // 3 holds
    const savings = computeGuardSavings(trades, guards, 10);
    expect(savings.holds).toBe(3);
    expect(savings.riskAvoided).toBe(30);
    expect(savings.expectedSaved).toBeCloseTo(30 * (1 - 2 / 3), 5);
  });

  it("computeGuardSavings with no guards saves nothing", () => {
    expect(computeGuardSavings([], [], 10)).toEqual({
      holds: 0,
      riskAvoided: 0,
      expectedSaved: 0,
    });
  });
});

describe("sessionPnlLine", () => {
  it("shows a zero-state before any settled trade", () => {
    expect(
      sessionPnlLine({ count: 0, wins: 0, losses: 0, net: 0, winRate: 0 }),
    ).toBe("no settled trades this session");
  });

  it("formats a profitable session with count and win rate", () => {
    expect(
      sessionPnlLine({ count: 3, wins: 2, losses: 1, net: 12.4, winRate: 66.67 }),
    ).toBe("+$12.40 · 3 trades · 67% win rate");
  });

  it("formats a losing session with a minus sign", () => {
    expect(
      sessionPnlLine({ count: 1, wins: 0, losses: 1, net: -8, winRate: 0 }),
    ).toBe("-$8.00 · 1 trade · 0% win rate");
  });
});

describe("sessionPnlByBroker", () => {
  const since = 1000;
  const trade = (
    status: string,
    openedAt: number,
    result: number,
    broker: string,
    brokerLabel?: string,
  ) => ({ status, openedAt, result, broker, brokerLabel });

  it("groups settled session trades per broker with net, count and win rate", () => {
    const rows = sessionPnlByBroker(
      [
        trade("win", 2000, 10, "pocketoption", "POCKET OPTION"),
        trade("loss", 3000, -5, "pocketoption", "POCKET OPTION"),
        trade("win", 2500, 12.4, "quotex", "QUOTEX"),
        trade("open", 4000, 0, "pocketoption"), // open → excluded
        trade("win", 500, 99, "deriv"), // before the window → excluded
      ],
      since,
    );
    expect(rows).toHaveLength(2);
    // Sorted by net, best first.
    expect(rows[0]).toMatchObject({
      broker: "quotex",
      label: "QUOTEX",
      count: 1,
      wins: 1,
      net: 12.4,
      winRate: 100,
    });
    expect(rows[1]).toMatchObject({
      broker: "pocketoption",
      label: "POCKET OPTION",
      count: 2,
      wins: 1,
      net: 5,
      winRate: 50,
    });
  });

  it("is empty with no settled trades in the window", () => {
    expect(sessionPnlByBroker([], since)).toEqual([]);
  });
});
