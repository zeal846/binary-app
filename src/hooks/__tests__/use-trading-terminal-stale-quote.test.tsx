// @vitest-environment jsdom
/**
 * Stale-quote gates inside useTradingTerminal.
 *
 * Both gates halt entries on a LIVE quote that stopped updating:
 * - the engine loop holds every auto entry and warns;
 * - a manual BUY/SELL click is refused with an error toast.
 *
 * The quote source is the only mocked boundary: the live-feed action returns
 * no tick (frozen quote) or a real price (fresh quote). The feed itself, the
 * quote age and both gates are the real code. The quintet and clock guards are
 * stubbed to "never block" so only the stale gate can decide these cases.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const placeCalls = vi.hoisted(() => [] as Record<string, unknown>[]);
// Quote source: null = the live feed returns no tick (a frozen quote).
const livePriceReply = vi.hoisted(() => ({ price: null as number | null }));
// Machine state — the auto loop only runs while the machine is engaged.
const machine = vi.hoisted(() => ({ running: true }));
const accountRows = vi.hoisted(() => [
  {
    _id: "demo-acc",
    broker: "pocketoption",
    accountType: "demo",
    balance: 50_000,
    initialBalance: 50_000,
    // Fresh sync → the matched demo account trades on the real-time DEMO feed.
    connected: true,
    syncedAt: Date.now(),
  },
]);
// Stable identity: a fresh settings object per render would re-run the
// settings-sync effect on every render.
const settingsDoc = vi.hoisted(() => {
  const doc: Record<string, unknown> = { _id: "settings-1" };
  Object.defineProperty(doc, "running", {
    get: () => machine.running,
    enumerable: true,
  });
  return doc;
});

// The generated Convex api is a single `anyApi` Proxy, so references cannot be
// compared. A path-keyed proxy gives every path a stable, distinct object.
const apiSentinels = vi.hoisted(() => {
  const proxies = new Map<string, object>();
  const get = (path: string) => (_t: unknown, key: string) => {
    const child = path ? `${path}.${key}` : key;
    if (!proxies.has(child)) {
      proxies.set(child, new Proxy({}, { get: get(child) }));
    }
    return proxies.get(child)!;
  };
  const api = new Proxy({}, { get: get("") }) as {
    trading: {
      accounts: { list: object };
      trades: { place: object };
      settings: { get: object };
    };
    brokers: { catalog: object };
  };
  return {
    api,
    accountsList: api.trading.accounts.list,
    place: api.trading.trades.place,
    settingsGet: api.trading.settings.get,
    catalog: api.brokers.catalog,
  };
});

vi.mock("@/convex/_generated/api", () => ({
  api: apiSentinels.api,
  internal: apiSentinels.api,
  components: {},
}));

// Stable identities: the feed poller keys its 2 s interval on the action
// identity, so a fresh arrow per render would reset the timer forever.
const placeMutation = vi.hoisted(
  () =>
    async (args: Record<string, unknown>) => {
      placeCalls.push(args);
      return { tradeId: "t-1" };
    },
);
const noopMutation = vi.hoisted(() => async () => ({}));
const actionMock = vi.hoisted(
  () =>
    async (_args: Record<string, unknown>) => {
      if (livePriceReply.price == null) {
        return { ok: false, error: "Feed unavailable." };
      }
      return { ok: true, price: livePriceReply.price, source: "test" };
    },
);

vi.mock("convex/react", () => ({
  useQuery: (fn: unknown) => {
    if (fn === apiSentinels.accountsList) return accountRows;
    if (fn === apiSentinels.catalog) return [];
    // `running` starts or stops the engine loop per test. The feed mode is NOT
    // persisted here: the matched demo account auto-resolves to the real-time
    // DEMO feed, so the quote age under test is real.
    if (fn === apiSentinels.settingsGet) return settingsDoc;
    return undefined;
  },
  useMutation: (fn: unknown) => (fn === apiSentinels.place ? placeMutation : noopMutation),
  useAction: () => actionMock,
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { name: "Tester", email: "tester@binary.ai" },
    signOut: vi.fn(),
  }),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
}));

// The guards under test are the stale gates — the quintet and bull/bear clock
// guards must not decide these cases, so they never block.
vi.mock("@/lib/signal-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signal-engine")>();
  return {
    ...actual,
    quintetVerdict: () => ({
      direction: "HOLD" as const,
      strength: 0,
      agreement: 0,
      conclusive: false,
      reason: null,
      indicators: [],
    }),
    clockLate: () => false,
  };
});

import { useTradingTerminal } from "@/hooks/use-trading-terminal";
import { toast } from "sonner";

describe("useTradingTerminal stale-quote gates", () => {
  beforeEach(() => {
    placeCalls.length = 0;
    livePriceReply.price = null; // frozen quote until a test says otherwise
    machine.running = true;
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.warning).mockClear();
  });

  afterEach(cleanup);

  it("holds the engine loop and warns while the live quote is frozen", async () => {
    renderHook(() => useTradingTerminal());

    await waitFor(
      () =>
        expect(toast.warning).toHaveBeenCalledWith(
          expect.stringMatching(/Stale quote .*Entries are held until the feed updates/i),
        ),
      // The first engine cycle settles inside the real feed's mount path, so
      // this window is generous on purpose.
      { timeout: 15000 },
    );
    // The loop returned before the read and before any entry.
    expect(placeCalls).toHaveLength(0);
  });

  it("refuses a manual entry while the live quote is frozen", async () => {
    const { result } = renderHook(() => useTradingTerminal());
    await waitFor(() => expect(result.current.selectedAccount).not.toBeNull());

    await act(async () => {
      await result.current.placeTrade("BUY");
    });

    expect(placeCalls).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/Stale quote .*BUY held until the feed updates/i),
    );
  });

  it("lets the same manual entry through once a fresh quote arrives", async () => {
    // Isolate the manual gate from the auto loop.
    machine.running = false;
    livePriceReply.price = 2400.5;

    const { result } = renderHook(() => useTradingTerminal());
    // The live poll applies a tick — the quote is no longer stale.
    await waitFor(() => expect(result.current.liveFeedStatus?.ok).toBe(true), {
      timeout: 8000,
    });
    await waitFor(() => expect(result.current.selectedAccount).not.toBeNull());

    await act(async () => {
      await result.current.placeTrade("BUY");
    });

    expect(placeCalls).toHaveLength(1);
    expect(placeCalls[0].direction).toBe("BUY");
  });
});
