import { api } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import { describe, expect, it } from "vitest";

/**
 * REAL trading-accounts tests — run against an actual in-memory Convex
 * backend (real schema, real indexes, real function modules). No mocks:
 * these call the genuine mutations/queries, including the auth gate.
 */
describe("Trading accounts (real backend)", () => {
  it("ensure creates demo + live rows for a broker on first connect", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });

    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.accountType).sort()).toEqual(["demo", "live"]);
    const demo = rows.find((r) => r.accountType === "demo");
    const live = rows.find((r) => r.accountType === "live");
    expect(demo?.connected).toBe(true);
    expect(live?.connected).toBe(true);
    // Demo seeds above live — the UI convention.
    expect(demo!.balance).toBeGreaterThan(live!.balance);
  });

  it("ensure does not reset an existing balance on re-connect", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    // Set a custom balance, then re-connect the same broker.
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const live = rows.find((r) => r.accountType === "live")!;
    await harness.mutation(api.trading.accounts.setBalance, {
      accountId: live._id,
      balance: 4321,
    });

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });

    const after = await t.run((ctx) => ctx.db.get(live._id));
    expect(after?.balance).toBe(4321);
  });

  it("list returns only the signed-in user's accounts", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    const listed = await harness.query(api.trading.accounts.list);
    expect(listed).toHaveLength(2);
    expect(listed.every((a) => String(a.userId) === String(userId))).toBe(true);

    // Another user sees nothing.
    const other = await t.query(api.trading.accounts.list);
    expect(other).toHaveLength(0);
  });

  it("setBalance matches the broker cabinet value and stamps the manual sync", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;

    const res = await harness.mutation(api.trading.accounts.setBalance, {
      accountId: demo._id,
      balance: 1234.56,
    });
    expect(res.ok).toBe(true);
    expect(res.balance).toBe(1234.56);

    const after = await t.run((ctx) => ctx.db.get(demo._id));
    expect(after?.balance).toBe(1234.56);
    expect(after?.initialBalance).toBe(1234.56);
    expect(after?.syncedAt).toBeGreaterThan(0);
    expect(after?.syncedFrom).toBe("manual");
  });

  it("setBalance rejects balances at or below 0", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;

    await expect(
      harness.mutation(api.trading.accounts.setBalance, {
        accountId: demo._id,
        balance: 0,
      }),
    ).rejects.toThrow("Balance must be greater than 0.");
  });

  it("setBalance is owner-scoped — another user's account is not found", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const other = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;

    await expect(
      other.harness.mutation(api.trading.accounts.setBalance, {
        accountId: demo._id,
        balance: 999,
      }),
    ).rejects.toThrow("Account not found");
  });

  it("resetAccount returns the balance to the broker-matched starting value", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.accounts.ensure, {
      broker: "pocketoption",
    });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("accounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    const demo = rows.find((r) => r.accountType === "demo")!;

    // Match the broker value (setBalance moves initialBalance with it), then
    // reset → back to the broker-matched value, not the artificial default.
    await harness.mutation(api.trading.accounts.setBalance, {
      accountId: demo._id,
      balance: 2000,
    });
    const res = await harness.mutation(api.trading.accounts.resetAccount, {
      accountId: demo._id,
    });
    expect(res.ok).toBe(true);

    const after = await t.run((ctx) => ctx.db.get(demo._id));
    expect(after?.balance).toBe(2000);
  });

  it("mutations require a signed-in user", async () => {
    const { t } = makeTestBackend();
    await expect(
      t.mutation(api.trading.accounts.ensure, { broker: "pocketoption" }),
    ).rejects.toThrow("Not authenticated");
    // list is a query and degrades to an empty array when signed out.
    const listed = await t.query(api.trading.accounts.list);
    expect(listed).toHaveLength(0);
  });
});
