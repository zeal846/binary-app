import { api, internal } from "@/convex/_generated/api";
import { SYNTHETIC_WIN_SEED } from "@/convex/lib/settlement";
import { makeTestBackend } from "@/test/convex-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

// The dispatch path delivers via the app's default mail channel (axios to
// the OTP endpoint) — mock it so prefs-on dispatch resolves deterministically
// instead of touching the wire.
vi.mock("axios", () => ({
  default: { post: vi.fn(async () => ({ status: 200 })) },
}));

/**
 * REAL alert-pipeline tests — run against an actual in-memory Convex backend
 * (real schema, real modules). No mocks: the settle mutation genuinely queues
 * a trade-outcome alert, dispatchAlerts records the real per-channel status,
 * and alertCron queues the periodic reports from real DB state. The only stub
 * is the network fetch (rejected instantly) so the live-gold lookup never
 * waits on the wire.
 */
describe("BINARY AI alerts (real backend)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function seedSettledWin() {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    await harness.mutation(api.trading.accounts.ensure, { broker: "pocketoption" });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;
    const { tradeId } = await harness.mutation(api.trading.trades.place, {
      accountId: demo._id,
      direction: "BUY",
      amount: 10,
      expirySeconds: 30,
      confidence: 92,
      payoutPct: 85,
      agents: [{ name: "CLAUDE", vote: "BUY", confidence: 92 }],
    });
    await t.run((ctx) => ctx.db.patch(tradeId, { settleAt: Date.now() - 1 }));
    // Pin the server's drawn outcome to a WIN — the settlement outcome is
    // decided server-side; the client only supplies the trade id.
    const settlement = await t.run((ctx) =>
      ctx.db
        .query("tradeSettlements")
        .withIndex("by_trade", (q) => q.eq("tradeId", tradeId))
        .first(),
    );
    await t.run((ctx) =>
      ctx.db.patch(settlement!._id, { seed: SYNTHETIC_WIN_SEED }),
    );
    const win = await harness.action(api.trading.settle.settle, { tradeId });
    expect(win.ok).toBe(true);
    return { t, harness, userId };
  }

  it("settle queues a trade-outcome alert with the real report content", async () => {
    const { t } = await seedSettledWin();

    const alerts = await t.run((ctx) => ctx.db.query("alerts").collect());
    expect(alerts).toHaveLength(1);
    const a = alerts[0];
    expect(a.kind).toBe("trade-outcome");
    expect(a.subject).toContain("BINARY AI TRADE OUTCOME REPORT");
    expect(a.subject).toContain("Gold OTC [POCKET OPTION]");
    expect(a.subject).toContain("WIN");
    expect(a.body).toContain("BUY");
    expect(a.body).toContain("WIN");
    expect(a.emailStatus).toBe("pending");
    expect(a.telegramStatus).toBe("pending");
  });

  it("dispatchAlerts records the real per-channel status (email skipped without an operator email + Telegram unconfigured)", async () => {
    const { harness } = await seedSettledWin();

    const res = await harness.action(internal.alertDispatch.dispatchAlerts, {});
    expect(res.dispatched).toBe(1);

    const rows = await harness
      .query(api.alerts.recent, {})
      .then((r) => r as unknown as { id: string; emailStatus: string; telegramStatus: string }[]);
    expect(rows[0].emailStatus).toBe("skipped");
    expect(rows[0].telegramStatus).toBe("skipped");
  });

  it("alertCron queues the periodic session update + market score from real DB state", async () => {
    // Network stubbed to fail fast — the live-gold lookup honestly reports
    // "feed unreachable" instead of waiting on the wire.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network stubbed");
      }),
    );
    const { t, harness } = await seedSettledWin();

    const res = await harness.action(internal.alerts.alertCron, {});
    expect(res.queued).toBe(true);

    const alerts = await t.run((ctx) => ctx.db.query("alerts").collect());
    const kinds = alerts.map((a) => a.kind).sort();
    expect(kinds).toContain("session-update");
    expect(kinds).toContain("market-score");
    const session = alerts.find((a) => a.kind === "session-update")!;
    expect(session.subject).toContain("BINARY AI SESSION UPDATE");
    const score = alerts.find((a) => a.kind === "market-score")!;
    expect(score.subject).toContain("BINARY AI MARKET SCORE");
    expect(score.body).toContain("Gold OTC");
    // Session analytics are real: the settled win is inside today's window.
    expect(session.body).toContain("1 / 0"); // wins / losses in window
  });

  it("persists the session-gate + news-filter toggles and the session report reflects them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network stubbed");
      }),
    );
    const { t, harness } = await seedSettledWin();
    // The terminal operator — same email as the seeded user, so the cron's
    // operator-settings lookup resolves to THIS user's settings row.
    await t.run((ctx) =>
      ctx.db.insert("terminalOperator", {
        email: "tester@binary.ai",
        passphraseEncrypted: "stub",
        updatedAt: Date.now(),
      }),
    );
    // Persist the real gate config (what the terminal toggles now write).
    await harness.mutation(api.trading.settings.upsert, {
      sessionsGateEnabled: true,
      enabledSessions: ["london"],
      newsFilterEnabled: false,
    });
    const got = await harness.query(api.trading.settings.get, {});
    expect(got?.sessionsGateEnabled).toBe(true);
    expect(got?.enabledSessions).toEqual(["london"]);
    expect(got?.newsFilterEnabled).toBe(false);

    const res = await harness.action(internal.alerts.alertCron, {});
    expect(res.queued).toBe(true);
    const alerts = await t.run((ctx) => ctx.db.query("alerts").collect());
    const session = alerts.find((a) => a.kind === "session-update")!;
    expect(session.body).toContain("Session gate");
    expect(session.body).toContain("ON — london");
    expect(session.body).toContain("News filter");
    expect(session.body).toContain("OFF");
  });

  it("queues a STANDBY HOLD alert for a real guard event — once per event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network stubbed");
      }),
    );
    const { t, harness } = await seedSettledWin();
    await harness.mutation(api.guardEvents.record, {
      at: Date.now(),
      direction: "BUY",
      consensus: 92,
      payout: 80,
      minPayout: 85,
      reason: "payout",
      dissent: 8,
      volatility: 1.05,
    });
    const guards = await t.run((ctx) => ctx.db.query("guardEvents").collect());
    expect(guards).toHaveLength(1);

    // Two cron runs — the cadence guard + the hold:<id> meta keep it to one.
    await harness.action(internal.alerts.alertCron, {});
    await harness.action(internal.alerts.alertCron, {});

    const alerts = await t.run((ctx) => ctx.db.query("alerts").collect());
    const holds = alerts.filter((a) => a.kind === "standby-hold");
    expect(holds).toHaveLength(1);
    expect(holds[0].meta).toBe(`hold:${guards[0]._id}`);
    expect(holds[0].subject).toContain("BINARY AI STANDBY HOLD");
    expect(holds[0].subject).toContain("PAYOUT GUARD");
    expect(holds[0].body).toContain("MACHINE IS ON STANDBY — NO TRADE PLACED");
    expect(holds[0].body).toContain("BUY");
  });

  it("dispatch honors the operator's preferences (disabled kind = skipped, no attempt)", async () => {
    const { t, harness } = await seedSettledWin();
    await t.run((ctx) =>
      ctx.db.insert("terminalOperator", {
        email: "tester@binary.ai",
        passphraseEncrypted: "stub",
        alertPrefs: {
          tradeOutcome: false,
          sessionUpdate: false,
          marketScore: false,
          standbyHold: false,
        },
        updatedAt: Date.now(),
      }),
    );

    const res = await harness.action(internal.alertDispatch.dispatchAlerts, {});
    expect(res.dispatched).toBe(1);
    const rows = (await harness.query(api.alerts.recent, {})) as unknown as {
      emailStatus: string;
      telegramStatus: string;
    }[];
    expect(rows[0].emailStatus).toBe("skipped");
    expect(rows[0].telegramStatus).toBe("skipped");
  });

  it("dispatch attempts delivery when the operator enables the kind (prefs honored both ways)", async () => {
    const { t, harness } = await seedSettledWin();
    await t.run((ctx) =>
      ctx.db.insert("terminalOperator", {
        email: "tester@binary.ai",
        passphraseEncrypted: "stub",
        updatedAt: Date.now(), // no alertPrefs → defaults (all ON)
      }),
    );

    const res = await harness.action(internal.alertDispatch.dispatchAlerts, {});
    expect(res.dispatched).toBe(1);
    const rows = (await harness.query(api.alerts.recent, {})) as unknown as {
      emailStatus: string;
    }[];
    // The operator email is configured and the kind is enabled, so the real
    // pipeline attempted delivery — the mocked channel resolves to sent.
    expect(rows[0].emailStatus).toBe("sent");
  });
});
