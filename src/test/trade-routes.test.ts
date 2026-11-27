import { api, internal } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it, vi } from "vitest";

// The reminder action emails through the app's mail channel (axios fallback).
// Same hermetic convention as subscriptions.test.ts: fail the transport fast
// so tests stay deterministic — the mailbox still logs delivered:false, which
// is exactly the outage path the action must handle.
vi.mock("axios", () => ({
  default: {
    post: vi.fn().mockRejectedValue(new Error("network unavailable in tests")),
  },
}));

/**
 * REAL trade-route tests — run against an actual in-memory Convex backend
 * (real schema, real indexes, real function modules). No mocks: these call
 * the genuine mutations/queries, including the auth gate, and prove the
 * trade-through paper trail: every routed broker ticket is persisted under
 * the owner, never leaks across users, can be confirmed, and is capped.
 */
describe("Trade routes (real backend)", () => {
  const ticket = {
    broker: "pocketoption",
    brokerLabel: "POCKET OPTION",
    pair: "Gold OTC",
    direction: "BUY" as const,
    amount: 10,
    payoutPct: 85,
    expirySeconds: 60,
  };

  async function seed() {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    return { t, harness, userId };
  }

  async function routeRows(t: ReturnType<typeof makeTestBackend>["t"], userId: Id<"users">) {
    return t.run((ctx) =>
      ctx.db
        .query("tradeRoutes")
        .withIndex("by_user_routed", (q) => q.eq("userId", userId))
        .order("desc")
        .collect(),
    );
  }

  it("route persists the exact ticket under the signed-in user", async () => {
    const { t, harness, userId } = await seed();
    const res = await harness.mutation(api.trading.tradeRoutes.route, ticket);
    expect(res.ok).toBe(true);
    expect(res.routedAt).toBeGreaterThan(0);

    const rows = await routeRows(t, userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].direction).toBe("BUY");
    expect(rows[0].pair).toBe("Gold OTC");
    expect(rows[0].amount).toBe(10);
    expect(rows[0].payoutPct).toBe(85);
    expect(rows[0].expirySeconds).toBe(60);
    expect(rows[0].brokerLabel).toBe("POCKET OPTION");
    expect(rows[0].routedAt).toBe(res.routedAt);
    // Not confirmed until the operator marks it inside the cabinet.
    expect(rows[0].confirmedAt).toBeUndefined();
  });

  it("rejects routing below the $1 minimum risk", async () => {
    const { harness } = await seed();
    await expect(
      harness.mutation(api.trading.tradeRoutes.route, {
        ...ticket,
        amount: 0.5,
      }),
    ).rejects.toThrow("Minimum risk is $1.");
  });

  it("requires a signed-in user", async () => {
    const { t } = await seed();
    await expect(
      t.mutation(api.trading.tradeRoutes.route, ticket),
    ).rejects.toThrow("Not authenticated");
  });

  it("confirm stamps only the owner's route", async () => {
    const { t, harness, userId } = await seed();
    await harness.mutation(api.trading.tradeRoutes.route, ticket);
    const rows = await routeRows(t, userId);
    const routeId = rows[0]._id;

    // Another user cannot confirm someone else's ticket.
    const other = await seed();
    await expect(
      other.harness.mutation(api.trading.tradeRoutes.confirm, { routeId }),
    ).rejects.toThrow("Route not found");

    // The owner can — confirmedAt is stamped.
    await harness.mutation(api.trading.tradeRoutes.confirm, { routeId });
    const row = await t.run((ctx) => ctx.db.get(routeId));
    expect(row?.confirmedAt).toBeGreaterThan(0);
  });

  it("list returns newest first and never leaks another user's routes", async () => {
    const { harness, userId } = await seed();
    const other = await seed();

    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "BUY",
      amount: 10,
    });
    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "SELL",
      amount: 25,
    });
    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "BUY",
      amount: 50,
    });
    await other.harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "SELL",
    });

    const mine = await harness.query(api.trading.tradeRoutes.list, {});
    expect(mine).toHaveLength(3);
    // Newest first.
    expect(mine[0].amount).toBe(50);
    expect(mine[2].amount).toBe(10);
    // Every row belongs to the caller.
    expect(mine.every((r) => r.userId === userId)).toBe(true);

    const theirs = await other.harness.query(api.trading.tradeRoutes.list, {});
    expect(theirs).toHaveLength(1);
    expect(theirs[0].direction).toBe("SELL");
  });

  it("stats aggregates routed vs confirmed per broker", async () => {
    const { t, harness, userId } = await seed();
    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "BUY",
      amount: 10,
    });
    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      direction: "SELL",
      amount: 25,
    });
    await harness.mutation(api.trading.tradeRoutes.route, {
      ...ticket,
      broker: "quotex",
      brokerLabel: "QUOTEX",
      direction: "BUY",
      amount: 50,
    });
    const rows = await routeRows(t, userId);
    await harness.mutation(api.trading.tradeRoutes.confirm, {
      routeId: rows.find((r) => r.amount === 10)!._id,
    });
    await harness.mutation(api.trading.tradeRoutes.confirm, {
      routeId: rows.find((r) => r.amount === 25)!._id,
    });

    const stats = await harness.query(api.trading.tradeRoutes.stats, {});
    const po = stats.find((s) => s.broker === "pocketoption")!;
    expect(po.routed).toBe(2);
    expect(po.confirmed).toBe(2);
    expect(po.brokerLabel).toBe("POCKET OPTION");
    const qx = stats.find((s) => s.broker === "quotex")!;
    expect(qx.routed).toBe(1);
    expect(qx.confirmed).toBe(0);
    // Sorted by routed volume, highest first.
    expect(stats[0].broker).toBe("pocketoption");
  });

  it("stats never leaks another user's routes", async () => {
    const { harness } = await seed();
    const other = await seed();
    await other.harness.mutation(api.trading.tradeRoutes.route, ticket);
    expect(await harness.query(api.trading.tradeRoutes.stats, {})).toEqual([]);
  });

  it("reminds the owner once for a 30-min-old unconfirmed route", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId } = await asUser();
    const oldAt = Date.now() - 40 * 60 * 1000;
    const routeId = await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        userId,
        broker: ticket.broker,
        brokerLabel: ticket.brokerLabel,
        pair: ticket.pair,
        direction: "BUY",
        amount: 10,
        payoutPct: 85,
        expirySeconds: 60,
        routedAt: oldAt,
      }),
    );

    const res = await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    expect(res.reminded).toBe(1);

    const row = await t.run((ctx) => ctx.db.get(routeId));
    expect(row?.remindedAt).toBeGreaterThan(0);
    expect(row?.confirmedAt).toBeUndefined();

    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(mail).toHaveLength(1);
    expect(mail[0].kind).toBe("route-reminder");
    expect(mail[0].to).toBe("tester@binary.ai");
    expect(mail[0].body).toContain("POCKET OPTION · BUY Gold OTC · $10.00");
    // Transport fails in tests → logged as undelivered, never dropped.
    expect(mail[0].delivered).toBe(false);

    // Idempotent — a second run reminds nothing and logs nothing new.
    const res2 = await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    expect(res2.reminded).toBe(0);
    const mailAfter = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(mailAfter).toHaveLength(1);
  });

  it("leaves fresh and already-confirmed routes alone", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId } = await asUser();
    const now = Date.now();
    const base = {
      userId,
      broker: ticket.broker,
      brokerLabel: ticket.brokerLabel,
      pair: ticket.pair,
      amount: 10,
      payoutPct: 85,
      expirySeconds: 60,
    };
    await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        ...base,
        direction: "BUY",
        routedAt: now - 5 * 60 * 1000, // too fresh
      }),
    );
    await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        ...base,
        direction: "SELL",
        routedAt: now - 40 * 60 * 1000, // old but already confirmed
        confirmedAt: now - 39 * 60 * 1000,
      }),
    );

    const res = await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    expect(res.reminded).toBe(0);
    const mail = await t.run((ctx) => ctx.db.query("operatorMailbox").collect());
    expect(mail).toHaveLength(0);
  });

  it("reminds per-broker delays: a short-override broker is due before the default", async () => {
    const { t, harness, userId } = await seed();
    const now = Date.now();
    const base = {
      userId,
      brokerLabel: "POCKET OPTION",
      pair: "Gold OTC",
      amount: 10,
      payoutPct: 85,
      expirySeconds: 60,
    };
    // QUOTEX has a 5-minute override; the route is 10 minutes old → due.
    const quotexRoute = await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        ...base,
        broker: "quotex",
        brokerLabel: "QUOTEX",
        direction: "BUY",
        routedAt: now - 10 * 60 * 1000,
      }),
    );
    // POCKET OPTION has no override → 30-minute global; the route is also 10
    // minutes old → still on standby.
    const poRoute = await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        ...base,
        broker: "pocketoption",
        direction: "SELL",
        routedAt: now - 10 * 60 * 1000,
      }),
    );

    await harness.mutation(api.trading.settings.upsert, {
      reminderDelayMinutes: 30,
      reminderDelayByBroker: { quotex: 5 },
    });

    const res = await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    expect(res.reminded).toBe(1);
    const po = await t.run((ctx) => ctx.db.get(poRoute));
    const qx = await t.run((ctx) => ctx.db.get(quotexRoute));
    expect(qx?.remindedAt).toBeGreaterThan(0); // short override → reminded now
    expect(po?.remindedAt).toBeUndefined(); // default delay not elapsed yet

    // Once the owner lowers the default to 5 minutes, the next cron run picks
    // up the pocketoption route too — and never re-reminds the quotex one.
    await harness.mutation(api.trading.settings.upsert, {
      reminderDelayByBroker: { quotex: 5, pocketoption: 5 },
    });
    const res2 = await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    expect(res2.reminded).toBe(1);
    const po2 = await t.run((ctx) => ctx.db.get(poRoute));
    expect(po2?.remindedAt).toBeGreaterThan(0);
    const mail = await t.run((ctx) =>
      ctx.db
        .query("operatorMailbox")
        .filter((q) => q.eq(q.field("kind"), "route-reminder"))
        .collect(),
    );
    expect(mail).toHaveLength(2);
    expect(mail.map((m) => m.to)).toEqual(["tester@binary.ai", "tester@binary.ai"]);
  });

  it("reminderLog returns the reminder timeline for the owner's routes only", async () => {
    const { t, harness, userId } = await seed();
    const oldAt = Date.now() - 40 * 60 * 1000;
    const routeId = await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        userId,
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        pair: "Gold OTC",
        direction: "BUY",
        amount: 10,
        payoutPct: 85,
        expirySeconds: 60,
        routedAt: oldAt,
      }),
    );

    // A different user's reminded route lives in the SAME backend — the log
    // must filter it out so reminder timelines never leak across owners.
    const otherUserId = await t.run((ctx) =>
      ctx.db.insert("users", {
        name: "Other",
        email: "other@binary.ai",
        role: "user",
      }),
    );
    const otherId = await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        userId: otherUserId as Id<"users">,
        broker: "quotex",
        brokerLabel: "QUOTEX",
        pair: "Gold OTC",
        direction: "SELL",
        amount: 5,
        payoutPct: 80,
        expirySeconds: 30,
        routedAt: oldAt,
      }),
    );

    await t.action(internal.trading.tradeRoutes.remindUnconfirmed, {});
    const log = await harness.query(api.trading.tradeRoutes.reminderLog, {});
    expect(log).toHaveLength(1);
    expect(log[0].routeId).toBe(routeId);
    expect(log[0].at).toBeGreaterThan(0);
    // The test transport fails → the failure is surfaced, not hidden.
    expect(log[0].delivered).toBe(false);

    // The other user's reminder was sent + logged, but never shows in ours.
    const allMail = await t.run((ctx) =>
      ctx.db
        .query("operatorMailbox")
        .filter((q) => q.eq(q.field("kind"), "route-reminder"))
        .collect(),
    );
    expect(allMail).toHaveLength(2);
    expect(allMail.some((m) => m.routeId === routeId)).toBe(true);
    expect(allMail.some((m) => m.routeId === otherId)).toBe(true);
  });

  it("caps route history per user, dropping the oldest", async () => {
    const { t, harness, userId } = await seed();
    // Pre-fill beyond the cap with direct inserts (arrange step).
    await t.run(async (ctx) => {
      for (let i = 0; i < 220; i++) {
        await ctx.db.insert("tradeRoutes", {
          userId,
          broker: ticket.broker,
          brokerLabel: ticket.brokerLabel,
          pair: ticket.pair,
          direction: i % 2 === 0 ? "BUY" : "SELL",
          amount: 1,
          payoutPct: 80,
          expirySeconds: 10,
          routedAt: 1_000 + i,
        });
      }
      return { inserted: 220 };
    });
    // One more real route triggers the trim (221 → 200).
    await harness.mutation(api.trading.tradeRoutes.route, ticket);
    const rows = await routeRows(t, userId);
    expect(rows.length).toBe(200);
    // The newest route (highest routedAt) survived.
    expect(rows[0].amount).toBe(10);
  });
});
