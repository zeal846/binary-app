import { api } from "@/convex/_generated/api";
import { DEFAULT_SETTINGS } from "@/convex/lib/constants";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL trading-settings tests — run against an actual in-memory Convex
 * backend (real schema, real function modules). No mocks: these call the
 * genuine mutations/queries, including the auth gate and the Confidence
 * Consensus Guide persistence used by the terminal.
 */
describe("Trading settings (real backend)", () => {
  it("persists a user-selectable confidence gate (70/75/80/85/90)", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceGate: 80,
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceGate).toBe(80);
  });

  it("snaps out-of-guide gate values to the nearest guide level", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceGate: 82,
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceGate).toBe(80);
  });

  it("persists the spike guard and clamps its volatility threshold", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      spikeGuardEnabled: true,
      spikeVolThreshold: 3, // out of the 1.2–2.0 band → clamped
    });

    let doc = await harness.query(api.trading.settings.get);
    expect(doc?.spikeGuardEnabled).toBe(true);
    expect(doc?.spikeVolThreshold).toBe(2);

    // A later unrelated update leaves the spike settings intact.
    await harness.mutation(api.trading.settings.upsert, {
      spikeGuardEnabled: false,
    });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.spikeGuardEnabled).toBe(false);
    expect(doc?.spikeVolThreshold).toBe(2);
  });

  it("uses the default gate when creating settings without one", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {});
    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceGate).toBe(DEFAULT_SETTINGS.confidenceGate);
  });

  it("rejects unauthenticated upserts (auth gate is real)", async () => {
    const { t } = makeTestBackend();

    await expect(
      t.mutation(api.trading.settings.upsert, { confidenceGate: 90 }),
    ).rejects.toThrow("Not authenticated");
  });

  it("keeps an existing gate when other settings change", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceGate: 85,
      riskAmount: 25,
    });
    await harness.mutation(api.trading.settings.upsert, {
      minPayout: 75,
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceGate).toBe(85);
    expect(doc?.riskAmount).toBe(25);
    expect(doc?.minPayout).toBe(75);
  });

  it("remembers a distinct confidence gate per broker", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceGate: 75,
      confidenceByBroker: { pocketoption: 75, quotex: 85 },
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceGate).toBe(75);
    expect(doc?.confidenceByBroker?.pocketoption).toBe(75);
    expect(doc?.confidenceByBroker?.quotex).toBe(85);
  });

  it("clamps per-broker gates to the nearest guide level", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    // Off-guide values (82, 87) snap to the nearest of 70/75/80/85/90.
    await harness.mutation(api.trading.settings.upsert, {
      confidenceByBroker: { pocketoption: 82, quotex: 87 },
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceByBroker?.pocketoption).toBe(80);
    expect(doc?.confidenceByBroker?.quotex).toBe(85);
  });

  it("keeps other brokers' gates when one broker's gate is updated", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceByBroker: { pocketoption: 75, quotex: 85 },
    });
    await harness.mutation(api.trading.settings.upsert, {
      confidenceByBroker: { pocketoption: 75, quotex: 90 },
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceByBroker?.pocketoption).toBe(75);
    expect(doc?.confidenceByBroker?.quotex).toBe(90);
  });

  it("remembers a distinct confidence gate per broker × timeframe context", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceByTimeframe: {
        "pocketoption:30s": 75,
        "pocketoption:1m": 85,
        "quotex:5m": 80,
      },
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceByTimeframe?.["pocketoption:30s"]).toBe(75);
    expect(doc?.confidenceByTimeframe?.["pocketoption:1m"]).toBe(85);
    expect(doc?.confidenceByTimeframe?.["quotex:5m"]).toBe(80);
  });

  it("clamps per-context gates to the nearest guide level", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    // Off-guide values (77, 88) snap to the nearest of 70/75/80/85/90.
    await harness.mutation(api.trading.settings.upsert, {
      confidenceByTimeframe: {
        "pocketoption:10s": 77,
        "pocketoption:3m": 88,
      },
    });

    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.confidenceByTimeframe?.["pocketoption:10s"]).toBe(75);
    expect(doc?.confidenceByTimeframe?.["pocketoption:3m"]).toBe(90);
  });

  it("persists the analytics playback speed per user", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      playbackSpeed: 2,
    });
    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.playbackSpeed).toBe(2);

    // A later unrelated update keeps it.
    await harness.mutation(api.trading.settings.upsert, { riskAmount: 25 });
    const doc2 = await harness.query(api.trading.settings.get);
    expect(doc2?.playbackSpeed).toBe(2);
    expect(doc2?.riskAmount).toBe(25);
  });

  it("defaults the playback speed to 1× when unset", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    await harness.mutation(api.trading.settings.upsert, {});
    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.playbackSpeed).toBe(1);
  });

  it("persists the trade-history mode filter per user", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      historyModeFilter: "manual",
    });
    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.historyModeFilter).toBe("manual");

    // A later unrelated update keeps it.
    await harness.mutation(api.trading.settings.upsert, { riskAmount: 25 });
    const doc2 = await harness.query(api.trading.settings.get);
    expect(doc2?.historyModeFilter).toBe("manual");
  });

  it("defaults the history-mode filter to all when unset", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();
    await harness.mutation(api.trading.settings.upsert, {});
    const doc = await harness.query(api.trading.settings.get);
    expect(doc?.historyModeFilter).toBe("all");
  });

  it("persists the dissent guard and clamps it to the safe band", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, { maxDissent: 30 });
    let doc = await harness.query(api.trading.settings.get);
    expect(doc?.maxDissent).toBe(30);

    // Out-of-band values snap back into the 5–95% band.
    await harness.mutation(api.trading.settings.upsert, { maxDissent: 120 });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.maxDissent).toBe(95);

    // A later unrelated update keeps it.
    await harness.mutation(api.trading.settings.upsert, { riskAmount: 25 });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.maxDissent).toBe(95);
  });

  it("keeps per-broker dissent memory intact across context updates", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      maxDissent: 40,
      maxDissentByBroker: { pocketoption: 30 },
      maxDissentByTimeframe: { "pocketoption:30s": 20 },
    });
    // The per-context maps are replace-semantics, so the terminal always
    // writes the full merged map — simulate that here.
    await harness.mutation(api.trading.settings.upsert, {
      maxDissentByBroker: { pocketoption: 30 },
      maxDissentByTimeframe: { "pocketoption:30s": 20, "pocketoption:1m": 50 },
    });

    const doc = await harness.query(api.trading.settings.get);
    // Broker default survives a context-only update; context memory keeps
    // the older context and gains the new one.
    expect(doc?.maxDissentByBroker?.pocketoption).toBe(30);
    expect(doc?.maxDissentByTimeframe?.["pocketoption:30s"]).toBe(20);
    expect(doc?.maxDissentByTimeframe?.["pocketoption:1m"]).toBe(50);
  });

  it("keeps per-broker memory intact when context gates change", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      confidenceGate: 75,
      confidenceByBroker: { pocketoption: 75 },
      confidenceByTimeframe: { "pocketoption:30s": 75 },
    });
    await harness.mutation(api.trading.settings.upsert, {
      confidenceByTimeframe: { "pocketoption:30s": 85, "pocketoption:1m": 80 },
    });

    const doc = await harness.query(api.trading.settings.get);
    // Broker default survives a context-only update.
    expect(doc?.confidenceByBroker?.pocketoption).toBe(75);
    expect(doc?.confidenceByTimeframe?.["pocketoption:30s"]).toBe(85);
    expect(doc?.confidenceByTimeframe?.["pocketoption:1m"]).toBe(80);
  });

  it("persists the pullback entry switch and defaults it to on", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    // A fresh settings row carries the default (pullback entry ON).
    await harness.mutation(api.trading.settings.upsert, {});
    let doc = await harness.query(api.trading.settings.get);
    expect(doc?.pullbackEntryEnabled).toBe(DEFAULT_SETTINGS.pullbackEntryEnabled);
    expect(doc?.pullbackEntryEnabled).toBe(true);

    // The operator switch persists …
    await harness.mutation(api.trading.settings.upsert, {
      pullbackEntryEnabled: false,
    });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.pullbackEntryEnabled).toBe(false);

    // … and a later unrelated update keeps it.
    await harness.mutation(api.trading.settings.upsert, { riskAmount: 25 });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.pullbackEntryEnabled).toBe(false);
    expect(doc?.riskAmount).toBe(25);
  });

  it("defaults Quantora auto-trade to OFF and persists the switch", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {});
    let doc = await harness.query(api.trading.settings.get);
    expect(doc?.quantoraAutoEnabled).toBe(DEFAULT_SETTINGS.quantoraAutoEnabled);
    expect(doc?.quantoraAutoEnabled).toBe(false);

    await harness.mutation(api.trading.settings.upsert, {
      quantoraAutoEnabled: true,
    });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.quantoraAutoEnabled).toBe(true);

    // An unrelated update keeps it.
    await harness.mutation(api.trading.settings.upsert, { riskAmount: 15 });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.quantoraAutoEnabled).toBe(true);
    expect(doc?.riskAmount).toBe(15);
  });

  it("persists the reminder delay and clamps it to the 5–1440 minute band", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.trading.settings.upsert, {
      reminderDelayMinutes: 45,
      reminderDelayByBroker: { quotex: 3, deriv: 9999 }, // both out of band
    });

    let doc = await harness.query(api.trading.settings.get);
    expect(doc?.reminderDelayMinutes).toBe(45);
    expect(doc?.reminderDelayByBroker?.quotex).toBe(5); // clamped up
    expect(doc?.reminderDelayByBroker?.deriv).toBe(1440); // clamped down

    // A later unrelated update leaves the reminder delay intact.
    await harness.mutation(api.trading.settings.upsert, { confidenceGate: 80 });
    doc = await harness.query(api.trading.settings.get);
    expect(doc?.reminderDelayMinutes).toBe(45);
    expect(doc?.reminderDelayByBroker?.quotex).toBe(5);
  });
});
