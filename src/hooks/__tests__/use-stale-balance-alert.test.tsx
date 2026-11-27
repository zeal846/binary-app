// @vitest-environment jsdom
/**
 * Stale-balance DIGEST (DOM level).
 *
 * The hook fires ONE toast per change event listing EVERY currently-stale
 * ledger — never one toast per ledger crossing, never on page load for
 * already-stale ledgers — and re-arms when a ledger is re-synced. The toast
 * fn is injected (no module mocks); all message math lives in pure lib
 * functions already covered by trade-route.test.ts.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STALE_SYNC_MS, useStaleBalanceAlert } from "@/hooks/use-stale-balance-alert";

const STALE = STALE_SYNC_MS;

function Harness({
  accounts,
  now,
  enabled = true,
  toastFn,
}: {
  accounts: Parameters<typeof useStaleBalanceAlert>[0];
  now: number;
  enabled?: boolean;
  toastFn: (message: string) => void;
}) {
  useStaleBalanceAlert(accounts, now, enabled, toastFn);
  return null;
}

function ledger(overrides: Record<string, unknown> = {}) {
  return {
    _id: "a1",
    accountType: "demo",
    broker: "pocketoption",
    brokerLabel: "POCKET OPTION",
    syncedAt: null,
    ...overrides,
  };
}

describe("useStaleBalanceAlert digest", () => {
  afterEach(cleanup);

  it("does not alert while every ledger is fresh", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("fires ONE digest listing all stale ledgers when one crosses the mark", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);
    expect(toastFn).toHaveBeenCalledWith(
      "1 stale balance is: POCKET OPTION demo — press S to re-anchor to the real broker values.",
    );
    // Time keeps ticking — never a duplicate for the same crossing.
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 60000}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);
  });

  it("digests a second ledger into ONE toast listing both", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);

    // A second ledger goes stale much later — one toast, both listed.
    rerender(
      <Harness
        accounts={[
          ledger({ syncedAt: 1000 }),
          ledger({ _id: "a2", accountType: "live", broker: "quotex", brokerLabel: "QUOTEX", syncedAt: 5000 }),
        ]}
        now={5000 + STALE + 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(2);
    expect(toastFn).toHaveBeenLastCalledWith(
      "2 stale balances are: POCKET OPTION demo, QUOTEX live — press S to re-anchor to the real broker values.",
    );
  });

  it("primes on mount — already-stale ledgers never alert on page load", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 9999}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 99999}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("re-arms after a re-sync so the next crossing joins a fresh digest", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);

    // Operator re-syncs (S / cabinet match) — digest re-arms silently.
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 999999 })]}
        now={1000000}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);

    // Goes stale again much later → a fresh digest.
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 999999 })]}
        now={999999 + STALE + 1}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(2);
  });

  it("consumes a crossing silently while alerts are muted", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE - 1}
        enabled={false}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 1}
        enabled={false}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
    // No late toast for the same crossing once alerts come back on.
    rerender(
      <Harness
        accounts={[ledger({ syncedAt: 1000 })]}
        now={1000 + STALE + 1000}
        enabled
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });
});
