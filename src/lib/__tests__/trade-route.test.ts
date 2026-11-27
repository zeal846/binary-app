import { describe, expect, it } from "vitest";

import {
  bridgeStatusSummary,
  bridgeSyncState,
  buildRouteTicket,
  reminderDelayUsedMinutes,
  reminderStatusLabel,
  routeAuditCsv,
  routeAuditStats,
  routeKey,
  routeReminderStatus,
  staleDigestMessage,
  summarizeStaleLedgers,
} from "@/lib/trade-route";
import type { RouteLike } from "@/lib/trade-route";
import {
  REMINDER_DELAY_MAX,
  REMINDER_DELAY_MIN,
  resolveReminderDelay,
} from "@/convex/lib/constants";

const STALE_MS = 10 * 60 * 1000;

const input = {
  broker: "pocketoption",
  brokerLabel: "POCKET OPTION",
  pair: "Gold OTC",
  direction: "BUY" as const,
  amount: 10,
  payoutPct: 85,
  expirySeconds: 60,
};

describe("buildRouteTicket", () => {
  it("builds the exact routable ticket from the terminal context", () => {
    expect(buildRouteTicket(input)).toEqual({
      broker: "pocketoption",
      brokerLabel: "POCKET OPTION",
      pair: "Gold OTC",
      direction: "BUY",
      amount: 10,
      payoutPct: 85,
      expirySeconds: 60,
    });
  });

  it("returns null before a direction exists — nothing to route", () => {
    expect(buildRouteTicket({ ...input, direction: null })).toBeNull();
  });
});

describe("summarizeStaleLedgers", () => {
  const acc = (id: string, accountType: string, broker: string, syncedAt: number | null, brokerLabel?: string) => ({
    _id: id,
    accountType,
    broker,
    brokerLabel,
    syncedAt,
  });

  it("lists only ledgers past the stale threshold, with dedupe keys", () => {
    const now = 1_000_000;
    const summary = summarizeStaleLedgers(
      [
        acc("a1", "demo", "pocketoption", now - STALE_MS - 1, "POCKET OPTION"),
        acc("a2", "live", "quotex", now - STALE_MS + 1), // still fresh
        acc("a3", "live", "deriv", now - STALE_MS - 5000, "DERIV"),
      ],
      now,
      STALE_MS,
    );
    expect(summary.keys).toEqual(["a1:demo", "a3:live"]);
    expect(summary.ledgers).toEqual([
      { accountType: "demo", label: "POCKET OPTION" },
      { accountType: "live", label: "DERIV" },
    ]);
  });

  it("falls back to the broker id when no label exists", () => {
    const summary = summarizeStaleLedgers(
      [acc("a1", "demo", "pocketoption", 0)],
      1_000_000,
      STALE_MS,
    );
    expect(summary.ledgers[0].label).toBe("POCKETOPTION");
  });

  it("treats never-matched ledgers as not stale (nothing to re-anchor)", () => {
    const summary = summarizeStaleLedgers(
      [acc("a1", "demo", "pocketoption", null)],
      1_000_000,
      STALE_MS,
    );
    expect(summary.keys).toEqual([]);
  });
});

describe("routeAuditStats", () => {
  it("computes per-broker rates, totals and the overall rate", () => {
    const audit = routeAuditStats([
      { broker: "pocketoption", brokerLabel: "POCKET OPTION", routed: 4, confirmed: 3 },
      { broker: "quotex", brokerLabel: "QUOTEX", routed: 2, confirmed: 0 },
    ]);
    expect(audit.total).toBe(6);
    expect(audit.confirmed).toBe(3);
    expect(audit.unconfirmed).toBe(3);
    expect(audit.overallRate).toBe(50);
    // Sorted by routed volume, rates attached.
    expect(audit.byBroker).toEqual([
      { broker: "pocketoption", brokerLabel: "POCKET OPTION", routed: 4, confirmed: 3, rate: 75 },
      { broker: "quotex", brokerLabel: "QUOTEX", routed: 2, confirmed: 0, rate: 0 },
    ]);
  });

  it("is zero-safe with no routes", () => {
    const audit = routeAuditStats([]);
    expect(audit.total).toBe(0);
    expect(audit.overallRate).toBe(0);
    expect(audit.unconfirmed).toBe(0);
    expect(audit.byBroker).toEqual([]);
  });

  it("sorts brokers by routed volume, highest first", () => {
    const audit = routeAuditStats([
      { broker: "a", brokerLabel: "A", routed: 1, confirmed: 0 },
      { broker: "b", brokerLabel: "B", routed: 5, confirmed: 5 },
    ]);
    expect(audit.byBroker[0].broker).toBe("b");
    expect(audit.byBroker[0].rate).toBe(100);
  });
});

describe("staleDigestMessage", () => {
  it("builds a single-ledger digest", () => {
    expect(
      staleDigestMessage([{ accountType: "demo", label: "POCKET OPTION" }]),
    ).toBe(
      "1 stale balance is: POCKET OPTION demo — press S to re-anchor to the real broker values.",
    );
  });

  it("lists every stale ledger in a multi-ledger digest", () => {
    expect(
      staleDigestMessage([
        { accountType: "demo", label: "POCKET OPTION" },
        { accountType: "live", label: "QUOTEX" },
      ]),
    ).toBe(
      "2 stale balances are: POCKET OPTION demo, QUOTEX live — press S to re-anchor to the real broker values.",
    );
  });

  it("returns an empty string when nothing is stale", () => {
    expect(staleDigestMessage([])).toBe("");
  });
});

describe("routeReminderStatus", () => {
  const route = (over: Partial<{ confirmedAt: number | null; remindedAt: number | null }> = {}) => ({
    broker: "pocketoption",
    routedAt: 1_000_000,
    confirmedAt: null as number | null,
    remindedAt: null as number | null,
    ...over,
  });

  it("counts down minutes until the reminder is due", () => {
    const status = routeReminderStatus(route(), undefined, 1_000_000, 30 * 60_000);
    expect(status).toEqual({ kind: "waiting", minutesLeft: 30 });
  });

  it("flags a ticket as due once the delay has elapsed", () => {
    const status = routeReminderStatus(
      route(),
      undefined,
      1_000_000 + 30 * 60_000 + 1,
      30 * 60_000,
    );
    expect(status).toEqual({ kind: "due" });
  });

  it("reports the reminder event with its delivery status", () => {
    const status = routeReminderStatus(
      route({ remindedAt: 1_200_000 }),
      { at: 1_200_000, delivered: false },
      2_000_000,
      30 * 60_000,
    );
    expect(status).toEqual({ kind: "reminded", at: 1_200_000, delivered: false });
  });

  it("falls back to remindedAt when no event row exists yet", () => {
    const status = routeReminderStatus(route({ remindedAt: 1_200_000 }), undefined, 2_000_000, 30 * 60_000);
    expect(status).toEqual({ kind: "reminded", at: 1_200_000, delivered: undefined });
  });

  it("has no reminder interest once confirmed", () => {
    expect(
      routeReminderStatus(route({ confirmedAt: 1_100_000, remindedAt: 1_050_000 }), undefined, 2_000_000, 30 * 60_000),
    ).toBeNull();
  });
});

describe("reminderStatusLabel", () => {
  it("labels the waiting / due / reminded states", () => {
    expect(reminderStatusLabel({ kind: "waiting", minutesLeft: 12 })).toBe("reminder in 12m");
    expect(reminderStatusLabel({ kind: "due" })).toBe("reminder due now");
    expect(
      reminderStatusLabel({ kind: "reminded", at: 1_200_000, delivered: true }),
    ).toBe("reminder sent at " + new Date(1_200_000).toISOString());
    expect(
      reminderStatusLabel({ kind: "reminded", at: 1_200_000, delivered: false }),
    ).toBe("reminder failed at " + new Date(1_200_000).toISOString());
  });

  it("labels confirmed tickets as confirmed", () => {
    expect(reminderStatusLabel(null)).toBe("confirmed");
  });
});

describe("routeAuditCsv", () => {
  const stats = [
    { broker: "pocketoption", brokerLabel: "POCKET OPTION", routed: 2, confirmed: 1 },
    { broker: "quotex", brokerLabel: "QUOTEX", routed: 1, confirmed: 0 },
  ];
  const recent = [
    {
      broker: "pocketoption",
      brokerLabel: "POCKET OPTION",
      direction: "BUY" as const,
      pair: "Gold OTC",
      amount: 10,
      routedAt: 1_000_000,
      confirmedAt: 1_100_000 as number | null,
    },
    {
      broker: "quotex",
      brokerLabel: "QUOTEX",
      direction: "SELL" as const,
      pair: "Gold OTC",
      amount: 25,
      routedAt: 900_000,
      confirmedAt: null as number | null,
      remindedAt: 1_050_000 as number | null,
    },
  ];

  it("writes the per-broker summary then the ticket timeline", () => {
    const csv = routeAuditCsv(stats, recent, {
      now: 1_200_000,
      delayMinutes: 30,
      reminders: {
        [routeKey(recent[1])]: { at: 1_050_000, delivered: false },
      },
    });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("broker,broker_label,routed,confirmed,confirmation_rate_pct");
    // Per-broker rows sorted by volume (pocketoption first, 50% rate).
    expect(lines[1]).toBe("pocketoption,POCKET OPTION,2,1,50.0");
    expect(lines[2]).toBe("quotex,QUOTEX,1,0,0.0");
    expect(lines[3]).toBe("");
    expect(lines[4]).toBe(
      "routed_at_utc,broker,direction,pair,amount_usd,status,reminder,reminder_minutes_left",
    );
    // Confirmed ticket → status confirmed, empty minutes cell (trailing ,).
    expect(lines[5]).toContain(",confirmed,confirmed,");
    // Unconfirmed + reminded + failed delivery → reminder column shows it;
    // already-reminded tickets have no minutes remaining (empty cell).
    expect(lines[6]).toContain("SELL");
    expect(lines[6]).toContain(",unconfirmed,");
    expect(lines[6]).toContain("reminder failed at");
    expect(lines[6].endsWith(",")).toBe(true);
  });

  it("writes a numeric minutes-remaining cell for sorting", () => {
    // A fresh, unconfirmed pocketoption ticket 2 minutes old → 28 left.
    const fresh: RouteLike = {
      broker: "pocketoption",
      brokerLabel: "POCKET OPTION",
      direction: "BUY",
      pair: "Gold OTC",
      amount: 10,
      routedAt: 1_000_000,
      confirmedAt: null,
    };
    const csv = routeAuditCsv(stats, [fresh], {
      now: 1_000_000 + 2 * 60_000,
      delayMinutes: 30,
    });
    const line = csv.split("\n")[5];
    // ...unconfirmed,reminder in 28m,28 — numeric sortable column.
    expect(line.endsWith(",unconfirmed,reminder in 28m,28")).toBe(true);
  });

  it("uses the per-broker delay override for the reminder column", () => {
    // A fresh unreminded quotex ticket, 10 minutes old — the 5-minute
    // override makes it due even though the 30-minute default hasn't elapsed.
    const csv = routeAuditCsv(
      stats,
      [{ ...recent[1], remindedAt: null }],
      {
        now: 900_000 + 10 * 60_000,
        delayMinutes: 30,
        delayByBroker: { quotex: 5 },
      },
    );
    const line = csv.split("\n")[5];
    // Due now → human label + 0 minutes left for sorting.
    expect(line.endsWith(",unconfirmed,reminder due now,0")).toBe(true);
  });

describe("reminderDelayUsedMinutes", () => {
  it("computes the actual delay that was in effect when a reminder fired", () => {
    expect(reminderDelayUsedMinutes(0, 30 * 60_000)).toBe(30);
    expect(reminderDelayUsedMinutes(0, 5 * 60_000)).toBe(5);
    expect(reminderDelayUsedMinutes(1000, 90_000 + 1000)).toBe(2);
  });
});
});

describe("resolveReminderDelay", () => {
  it("prefers the per-broker override, then the global default", () => {
    expect(resolveReminderDelay("quotex", 30, { quotex: 5 })).toBe(5);
    expect(resolveReminderDelay("pocketoption", 30, { quotex: 5 })).toBe(30);
    expect(resolveReminderDelay("pocketoption", undefined, undefined)).toBe(30);
  });

  it("clamps to the 5–1440 minute band", () => {
    expect(resolveReminderDelay("quotex", 30, { quotex: 1 })).toBe(REMINDER_DELAY_MIN);
    expect(resolveReminderDelay("quotex", 30, { quotex: 9999 })).toBe(REMINDER_DELAY_MAX);
    expect(resolveReminderDelay("quotex", 2)).toBe(REMINDER_DELAY_MIN);
  });
});

describe("bridgeSyncState", () => {
  const now = 1_000_000;

  it("classifies a fresh ledger as synced", () => {
    expect(bridgeSyncState({ syncedAt: now - 60_000 }, now, STALE_MS)).toBe(
      "synced",
    );
  });

  it("flags the final two minutes before the stale edge as near-stale", () => {
    expect(
      bridgeSyncState({ syncedAt: now - (STALE_MS - 90_000) }, now, STALE_MS),
    ).toBe("near-stale");
  });

  it("flags a ledger past the no-match window as stale", () => {
    expect(
      bridgeSyncState({ syncedAt: now - (STALE_MS + 1) }, now, STALE_MS),
    ).toBe("stale");
  });

  it("flags ledgers that were never matched to a broker balance", () => {
    expect(bridgeSyncState(null, now, STALE_MS)).toBe("never");
    expect(bridgeSyncState({ syncedAt: null }, now, STALE_MS)).toBe("never");
    expect(bridgeSyncState(undefined, now, STALE_MS)).toBe("never");
  });
});

describe("bridgeStatusSummary", () => {
  const now = 1_000_000;

  it("counts every ledger state across the bridge", () => {
    const summary = bridgeStatusSummary(
      [
        { syncedAt: now - 10_000 }, // synced
        { syncedAt: now - (STALE_MS - 30_000) }, // near-stale
        { syncedAt: now - (STALE_MS + 5_000) }, // stale
        { syncedAt: null }, // never
      ],
      now,
      STALE_MS,
    );
    expect(summary).toEqual({
      total: 4,
      synced: 1,
      nearStale: 1,
      stale: 1,
      never: 1,
    });
  });

  it("returns zeros for an empty bridge", () => {
    expect(bridgeStatusSummary([], now, STALE_MS)).toEqual({
      total: 0,
      synced: 0,
      nearStale: 0,
      stale: 0,
      never: 0,
    });
  });
});
