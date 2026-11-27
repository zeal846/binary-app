// @vitest-environment jsdom
/**
 * Settle-triggered re-anchor reminders (DOM level).
 *
 * The hook fires ONE reminder per newly-settled trade — never on page load
 * for pre-existing history, never for trades on accounts that were never
 * matched to a real broker balance (nothing to re-anchor), and never
 * replayed when alerts are muted. The toast fn is injected (no module mocks).
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  settleReanchorMessage,
  useSettleReanchorReminder,
} from "@/hooks/use-settle-reanchor-reminder";
import type { SettledTradeLike } from "@/hooks/use-settle-reanchor-reminder";

type ToastCall = [
  message: string,
  action?: { label: string; onClick: () => void },
];

function Harness({
  trades,
  accounts,
  enabled = true,
  toastFn,
}: {
  trades: SettledTradeLike[];
  accounts: Parameters<typeof useSettleReanchorReminder>[1];
  enabled?: boolean;
  toastFn: (message: string, action?: { label: string; onClick: () => void }) => void;
}) {
  useSettleReanchorReminder(trades, accounts, enabled, toastFn);
  return null;
}

function trade(overrides: Partial<SettledTradeLike> = {}): SettledTradeLike {
  return {
    _id: "t1",
    accountId: "a1",
    accountType: "live",
    broker: "pocketoption",
    brokerLabel: "POCKET OPTION",
    direction: "BUY",
    pair: "Gold OTC",
    amount: 10,
    result: 8,
    status: "win",
    closedAt: 5000,
    ...overrides,
  };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    _id: "a1",
    syncedAt: 1000,
    ...overrides,
  };
}

describe("useSettleReanchorReminder", () => {
  afterEach(cleanup);

  it("builds a message naming the broker, account and settled P&L", () => {
    const msg = settleReanchorMessage(
      trade({ result: -10, direction: "SELL", accountType: "demo" }),
    );
    expect(msg).toContain("−$10.00");
    expect(msg).toContain("SELL Gold OTC");
    expect(msg).toContain("POCKET OPTION demo");
    expect(msg).toContain("re-anchor (S)");
  });

  it("primes on mount — pre-existing settled trades never alert", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
    // Same trade still present — still no reminder.
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("fires ONE reminder when a trade newly settles on a matched account", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness trades={[]} accounts={[account()]} toastFn={toastFn} />,
    );
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);
    const [message, action] = toastFn.mock.calls[0] as ToastCall;
    expect(message).toContain("+$8.00 BUY Gold OTC");
    expect(action?.label).toBe("Re-anchor (S)");
    // Re-renders with the same history never fire again.
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);
  });

  it("attaches a re-anchor action that opens the balance editor for the settled account type", () => {
    const click = vi.fn();
    const el = { click } as unknown as HTMLElement;
    document.querySelector = vi.fn((sel: string) => (sel === "[data-balance-sync=\"live\"]" ? el : null)) as never;
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness trades={[]} accounts={[account()]} toastFn={toastFn} />,
    );
    rerender(
      <Harness trades={[trade()]} accounts={[account()]} toastFn={toastFn} />,
    );
    const [, action] = toastFn.mock.calls[0] as ToastCall;
    action?.onClick();
    expect(document.querySelector).toHaveBeenCalledWith(
      "[data-balance-sync=\"live\"]",
    );
    expect(click).toHaveBeenCalled();
  });

  it("never reminds for accounts that were never matched to a broker balance", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        trades={[]}
        accounts={[account({ syncedAt: null })]}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account({ syncedAt: null })]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("consumes a settlement silently while alerts are muted", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness
        trades={[]}
        accounts={[account()]}
        enabled={false}
        toastFn={toastFn}
      />,
    );
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        enabled={false}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
    // No late reminder once alerts come back on.
    rerender(
      <Harness
        trades={[trade()]}
        accounts={[account()]}
        enabled
        toastFn={toastFn}
      />,
    );
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("reminds for a second newly-settled trade independently", () => {
    const toastFn = vi.fn();
    const { rerender } = render(
      <Harness trades={[]} accounts={[account()]} toastFn={toastFn} />,
    );
    rerender(
      <Harness trades={[trade()]} accounts={[account()]} toastFn={toastFn} />,
    );
    expect(toastFn).toHaveBeenCalledTimes(1);
    rerender(
      <Harness
        trades={[trade(), trade({ _id: "t2", result: -10, status: "loss" })]}
        accounts={[account()]}
        toastFn={toastFn}
      />,
    );
    expect(toastFn).toHaveBeenCalledTimes(2);
    const [message] = toastFn.mock.calls[1] as ToastCall;
    expect(message).toContain("−$10.00");
  });
});
