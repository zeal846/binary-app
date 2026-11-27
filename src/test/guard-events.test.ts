import { api } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL guard-event tests — run against an actual in-memory Convex backend
 * (real schema, real validators, real function modules). No mocks: these
 * call the genuine mutations/queries, including the auth gate and the
 * reason/dissent fields persisted for the CSV export.
 */
describe("Guard events (real backend)", () => {
  it("persists a dissent-reasoned hold with its dissent value", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    const at = Date.now();
    await harness.mutation(api.guardEvents.record, {
      at,
      direction: "BUY",
      consensus: 92,
      payout: 85,
      minPayout: 80,
      reason: "dissent",
      dissent: 55,
    });

    const rows = await harness.query(api.guardEvents.list);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe("dissent");
    expect(rows[0].dissent).toBe(55);
    expect(rows[0].consensus).toBe(92);
    expect(rows[0].direction).toBe("BUY");
  });

  it("persists a spike-reasoned hold with its volatility ratio", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.guardEvents.record, {
      at: Date.now(),
      direction: "BUY",
      consensus: 92,
      payout: 85,
      minPayout: 80,
      reason: "spike",
      dissent: 10,
      volatility: 1.6,
    });

    const rows = await harness.query(api.guardEvents.list);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe("spike");
    expect(rows[0].volatility).toBe(1.6);
    expect(rows[0].dissent).toBe(10);
  });

  it("persists payout-reasoned holds and rejects unknown reasons", async () => {
    const { asUser } = makeTestBackend();
    const { harness } = await asUser();

    await harness.mutation(api.guardEvents.record, {
      at: Date.now(),
      direction: "SELL",
      consensus: 90,
      payout: 78,
      minPayout: 85,
      reason: "payout",
      dissent: 12,
    });

    const rows = await harness.query(api.guardEvents.list);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe("payout");
    expect(rows[0].dissent).toBe(12);

    // The validator rejects anything outside { payout | dissent }.
    await expect(
      (harness.mutation as (fn: unknown, args: unknown) => Promise<unknown>)(
        api.guardEvents.record,
        {
          at: Date.now(),
          direction: "BUY",
          consensus: 90,
          payout: 80,
          minPayout: 85,
          reason: "bogus",
          dissent: 5,
        },
      ),
    ).rejects.toThrow();
  });
});
