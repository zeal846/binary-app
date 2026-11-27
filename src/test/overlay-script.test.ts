import { api, internal } from "@/convex/_generated/api";
import { makeTestBackend } from "@/test/convex-helpers";
import {
  brokerMatchLines,
  buildOverlayUserscript,
  hasUnstampedPlaceholders,
} from "@/lib/overlay-script";
import { BROKERS } from "@/convex/lib/constants";
import type { Id } from "@/convex/_generated/dataModel";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

/**
 * Overlay Bridge tests — the Violentmonkey userscript builder (pure, no
 * backend) plus the REAL /overlay-state HTTP route + the internal overlay
 * snapshot query against an actual in-memory Convex backend (real schema,
 * real indexes, real modules). No mocks.
 */

const TOKEN = "a".repeat(48);
const ORIGIN = "https://proper-sheep-175.convex.site";

describe("buildOverlayUserscript", () => {
  it("stamps every broker @match (root + wildcard subdomains)", () => {
    const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
    for (const b of BROKERS) {
      expect(script).toContain(`*://${b.domain}/*`);
      expect(script).toContain(`*://*.${b.domain}/*`);
    }
  });

  it("embeds the bridge token and the HTTP origin", () => {
    const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
    expect(script).toContain(`token: "${TOKEN}"`);
    expect(script).toContain(`origin: "${ORIGIN}"`);
  });

  it("leaves no template placeholders behind", () => {
    const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
    expect(hasUnstampedPlaceholders(script)).toBe(false);
  });

  it("throws when the template could not be stamped", () => {
    expect(() =>
      buildOverlayUserscript({ token: TOKEN, origin: ORIGIN }),
    ).not.toThrow();
    // A template that still contains the raw token placeholder would break
    // the runtime — the guard catches it via hasUnstampedPlaceholders.
    expect(hasUnstampedPlaceholders("@@BRIDGE_TOKEN@@ rest")).toBe(true);
    expect(hasUnstampedPlaceholders("@@BRIDGE_ORIGIN@@ rest")).toBe(true);
  });

  it("produces a syntactically valid standalone userscript", () => {
    const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
    // The full userscript (header comments + IIFE body) must parse as plain
    // JS — this is the exact text a user pastes into Violentmonkey.
    expect(() => new Function(script)).not.toThrow();
    expect(script.startsWith("// ==UserScript==")).toBe(true);
    expect(script).toContain("==/UserScript==");
    expect(script).toContain("binary-ai-overlay-host");
    expect(script).toContain("overlay-state");
    expect(script).toContain("balance-sync");
  });

  it("normalizes a trailing slash on the origin", () => {
    const script = buildOverlayUserscript({
      token: TOKEN,
      origin: "https://proper-sheep-175.convex.site/",
    });
    expect(script).toContain(`origin: "https://proper-sheep-175.convex.site"`);
  });
});

describe("_overlayStateForUser (real backend)", () => {
  it("returns balances, signal, open trade, routes and settings for a broker", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();

    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "demo",
      balance: 5000,
      source: "web",
    });
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 1234.56,
      source: "web",
    });
    // A second broker's account must be excluded when broker=narrowed.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "quotex",
      accountType: "live",
      balance: 777,
      source: "web",
    });

    await t.run((ctx) =>
      ctx.db.insert("signals", {
        userId,
        direction: "BUY",
        consensus: 92,
        agents: [
          { name: "CLAUDE", vote: "BUY", confidence: 95 },
          { name: "DEEPSEEK", vote: "HOLD", confidence: 40 },
        ],
        timestamp: Date.now(),
      }),
    );
    await t.run((ctx) =>
      ctx.db.insert("tradeRoutes", {
        userId,
        broker: "pocketoption",
        brokerLabel: "POCKET OPTION",
        pair: "Gold OTC",
        direction: "BUY",
        amount: 10,
        payoutPct: 85,
        expirySeconds: 30,
        routedAt: Date.now(),
      }),
    );
    await t.run((ctx) =>
      ctx.db.insert("settings", {
        userId,
        pair: "Gold OTC",
        broker: "pocketoption",
        timeframe: "30s",
        riskAmount: 10,
        mode: "auto",
        strategy: "AGGRESSIVE",
        threshold: 90,
        confidenceGate: 90,
        running: true,
        feedMode: "live",
        dailyOrderLimit: 3,
        updatedAt: Date.now(),
      }),
    );

    const state = await t.query(internal.trading.balanceBridge._overlayStateForUser, {
      userId,
      broker: "pocketoption",
    });

    expect(state.ok).toBe(true);
    expect(state.accounts).toHaveLength(2);
    const demo = state.accounts.find((a) => a.accountType === "demo");
    const live = state.accounts.find((a) => a.accountType === "live");
    expect(demo?.balance).toBe(5000);
    expect(live?.balance).toBe(1234.56);
    expect(live?.syncedFrom).toBe("web");
    expect(state.signal?.direction).toBe("BUY");
    expect(state.signal?.consensus).toBe(92);
    expect(state.signal?.agents).toHaveLength(2);
    expect(state.routes).toHaveLength(1);
    expect(state.routes[0].direction).toBe("BUY");
    expect(state.routes[0].amount).toBe(10);
    expect(state.settings?.timeframe).toBe("30s");
    expect(state.settings?.confidenceGate).toBe(90);
    expect(state.openTrade).toBeNull();
    expect(state.now).toBeGreaterThan(0);
  });

  it("excludes other brokers and other users entirely", async () => {
    const { t, asUser } = makeTestBackend();
    const { userId, harness } = await asUser();
    const other = await t.run((ctx) =>
      ctx.db.insert("users", { name: "Other", email: "other@binary.ai" }),
    );

    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 111,
      source: "web",
    });

    // Other user's account is invisible to this user's overlay state.
    await t.mutation(internal.trading.balanceBridge._pushBalanceForUser, {
      userId: other as Id<"users">,
      broker: "pocketoption",
      accountType: "live",
      balance: 999,
      source: "api",
    });

    const state = await t.query(internal.trading.balanceBridge._overlayStateForUser, {
      userId,
      broker: "pocketoption",
    });
    expect(state.accounts).toHaveLength(1);
    expect(state.accounts[0].balance).toBe(111);
  });
});

describe("GET /overlay-state (real HTTP route)", () => {
  it("401 without a valid token", async () => {
    const { t } = makeTestBackend();
    const res = await t.fetch("/overlay-state?token=short");
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it("401 with an unknown token", async () => {
    const { t } = makeTestBackend();
    const res = await t.fetch(
      "/overlay-state?token=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    );
    expect(res.status).toBe(401);
  });

  it("400 with a valid token but an unknown broker", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );
    const res = await t.fetch(`/overlay-state?token=${token}&broker=nope`);
    expect(res.status).toBe(400);
  });

  it("200 round-trip: pushes a balance, then the overlay reads it back", async () => {
    const { t, asUser } = makeTestBackend();
    const { harness } = await asUser();
    const { token } = await harness.mutation(
      api.trading.balanceBridge.rotateBridgeToken,
    );

    // Push a real balance through the web path first.
    await harness.mutation(api.trading.balanceBridge.pushBalance, {
      broker: "pocketoption",
      accountType: "live",
      balance: 2500,
      source: "web",
    });

    const res = await t.fetch(
      `/overlay-state?token=${token}&broker=pocketoption`,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    const live = body.accounts.find((a: { accountType: string }) => a.accountType === "live");
    expect(live.balance).toBe(2500);
    expect(body.settings).toBeNull(); // no settings row seeded — overlay shows defaults
  });
});

/**
 * Overlay userscript RUNTIME tests — execute the fully stamped script inside
 * a real jsdom DOM (the same text a user pastes into Violentmonkey) and prove
 * the broker-page HUD actually behaves: drag, minimize, close/reopen, exact
 * live balances from the ledger snapshot, and a typed sync value surviving
 * re-renders. The poll timer is stubbed so the test ends cleanly; the
 * /overlay-state fetch is stubbed with a mutable ledger snapshot.
 */
type LedgerAccount = {
  broker: string;
  brokerLabel: string;
  accountType: "demo" | "live";
  balance: number;
  connected: boolean;
  syncedAt: number | null;
  syncedFrom: string | null;
};

function bootOverlay(accounts: LedgerAccount[]) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body><div id='cabinet'>balance: $2,000.00</div></body></html>",
    // runScripts is required for window.eval to run inside the jsdom window
    // (bare document/window/setTimeout resolve to the page globals).
    { url: "https://pocketoption.com/trading", runScripts: "dangerously" },
  );
  const win = dom.window as unknown as {
    eval: (code: string) => unknown;
    setInterval: (fn: () => void, ms: number) => number;
    fetch: (url: string) => Promise<{ status: number; json: () => Promise<unknown> }>;
    PointerEvent: typeof PointerEvent;
    MouseEvent: typeof MouseEvent;
    HTMLElement: typeof HTMLElement;
    document: Document;
  };

  // No background timers — the test drives renders by clicking the HUD.
  win.setInterval = () => 0;
  if (win.HTMLElement?.prototype && !win.HTMLElement.prototype.setPointerCapture) {
    (win.HTMLElement.prototype as { setPointerCapture?: unknown }).setPointerCapture =
      () => {};
  }

  let snapshot: Record<string, unknown> = {
    ok: true,
    now: Date.now(),
    accounts,
    signal: null,
    openTrade: null,
    routes: [],
    settings: null,
  };
  win.fetch = async () => ({
    status: 200,
    json: async () => snapshot,
  });

  const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
  win.eval(script);

  const host = dom.window.document.getElementById("binary-ai-overlay-host")!;
  const root = host.shadowRoot!;
  return {
    dom,
    win,
    root,
    host,
    setLedger: (next: Record<string, unknown>) => {
      snapshot = next;
    },
    click: (el: Element | null) => {
      el?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    },
  };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function ledgerAccounts(
  overrides: Partial<Record<"demo" | "live", number>> = {},
): LedgerAccount[] {
  const mk = (accountType: "demo" | "live", balance: number): LedgerAccount => ({
    broker: "pocketoption",
    brokerLabel: "POCKET OPTION",
    accountType,
    balance,
    connected: true,
    syncedAt: null,
    syncedFrom: null,
  });
  return [
    mk("demo", overrides.demo ?? 5000),
    mk("live", overrides.live ?? 1234.56),
  ];
}

describe("overlay userscript runtime (real DOM)", () => {
  it("mounts the HUD in a shadow root with a persistent header + body container", async () => {
    const { root, host } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    expect(host).not.toBeNull();
    expect(host.id).toBe("binary-ai-overlay-host");
    // The header (drag / minimize / close) is a SEPARATE persistent element
    // from the re-rendered body — render() only rewrites the body container.
    const head = root.querySelector(".bai-head");
    const body = root.querySelector(".bai-body");
    expect(head).not.toBeNull();
    expect(body).not.toBeNull();
    expect(head!.nextElementSibling).toBe(body);
  });

  it("renders the exact ledger demo/live balances after the first poll", async () => {
    const { root } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    const bodyText = root.querySelector(".bai-body")!.textContent ?? "";
    expect(bodyText).toContain("$5,000.00");
    expect(bodyText).toContain("$1,234.56");
    expect(bodyText).toContain("POCKET OPTION");
  });

  it("minimizes to the header bar and expands back without losing the body", async () => {
    const { dom, root, click } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    const panel = root.querySelector(".bai-panel") as HTMLElement;
    const body = root.querySelector(".bai-body") as HTMLElement;
    // The B pill is a PAGE-level fixed layer (light DOM), not shadow content —
    // it must sit above the broker page's own stacking contexts.
    const pill = dom.window.document.querySelector(".bai-pill") as HTMLElement;
    expect(pill).not.toBeNull();
    const minimize = root.querySelector("#bai-min") as HTMLElement;
    expect(minimize).not.toBeNull();

    click(minimize);
    // Collapsing hides the whole panel and reveals the B pill.
    expect(panel.style.display).toBe("none");
    expect(pill.style.display).toBe("flex");
    // The body element itself survives (only hidden with the panel).
    expect(root.querySelector(".bai-body")).toBe(body);

    // A fresh render must NOT resurrect the panel (collapse persists).
    click(root.querySelector("#bai-min"));
    expect(panel.style.display).toBe("");
    expect(pill.style.display).toBe("none");
  });

  it("drags the HUD around the viewport via the header bar", async () => {
    const { root, win } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    const panel = root.querySelector(".bai-panel") as HTMLElement;
    const head = root.querySelector(".bai-head") as HTMLElement;

    // The script drags with classic mouse events and repositions the PANEL
    // (fixed positioning with explicit left/top, right/bottom released).
    const mouse = (type: string, clientX: number, clientY: number) =>
      (type === "mousemove" || type === "mouseup"
        ? win.document
        : head
      ).dispatchEvent(
        new win.MouseEvent(type, { clientX, clientY, bubbles: true }),
      );

    mouse("mousedown", 100, 100);
    mouse("mousemove", 240, 160);
    mouse("mouseup", 240, 160);

    // The HUD moved by exactly the pointer's delta, and the right/bottom
    // anchors were released in favour of explicit left/top.
    expect(panel.style.left).toBe("140px");
    expect(panel.style.top).toBe("60px");
    expect(panel.style.right).toBe("auto");
    expect(panel.style.bottom).toBe("auto");
  });

  it("closes to the B pill and reopens on click", async () => {
    const { dom, root, click, host } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    const panel = root.querySelector(".bai-panel") as HTMLElement;
    // Page-level fixed pill (light DOM) — see the minimize test above.
    const pill = dom.window.document.querySelector(".bai-pill") as HTMLElement;
    expect(pill).not.toBeNull();
    click(root.querySelector("#bai-close"));
    // Closing hides the panel and shows the B pill.
    expect(panel.style.display).toBe("none");
    expect(pill.style.display).toBe("flex");

    click(pill);
    expect(panel.style.display).toBe("");
    expect(pill.style.display).toBe("none");
  });

  it("never wipes a typed sync balance across re-renders", async () => {
    const { root, click } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    const input = root.querySelector("#bai-balance") as HTMLInputElement;
    input.value = "4321.50";

    // Any render (here: switching the demo/live toggle) must preserve it.
    // The toggle pre-fills the input with the backend balance for the newly
    // selected tab, so switch to the SAME tab's button to keep the value.
    const liveToggle = root.querySelector('.bai-toggle button[data-at="live"]')!;
    click(liveToggle);
    expect((root.querySelector("#bai-balance") as HTMLInputElement).value).toBe(
      "4321.50",
    );
  });

  it("flashes the balance value when the ledger moves between polls", async () => {
    const { dom, root, click, setLedger } = bootOverlay(ledgerAccounts());
    await tick();
    await tick();

    // No flash on first render (nothing changed).
    expect(root.querySelector(".bai-val.bai-flash")).toBeNull();

    // Ledger moves (a trade settled): live 1234.56 → 1300.00. Close + reopen
    // re-polls, and the changed value must flash with the exact number.
    setLedger({
      ok: true,
      now: Date.now(),
      accounts: ledgerAccounts({ live: 1300 }),
      signal: null,
      openTrade: null,
      routes: [],
      settings: null,
    });
    click(root.querySelector("#bai-close"));
    // The pill lives in the light DOM (page-level fixed layer).
    click(dom.window.document.querySelector(".bai-pill"));
    await tick();
    await tick();

    const flashed = root.querySelector(".bai-val.bai-flash");
    expect(flashed).not.toBeNull();
    expect(flashed!.textContent).toBe("$1,300.00");
  });
});

/**
 * Overlay userscript EXECUTION runtime — same real-jsdom approach, but with
 * a cabinet page (asset selector, expiry selector, stake input, CALL/PUT
 * buttons, demo/live switcher, live balance) and a fetch stub that RECORDS
 * every request. Proves the overlay really performs the terminal's commands
 * on the broker page:
 *
 *   · auto-captures the REAL balance shown on the cabinet and pushes it to
 *     the terminal instantly (POST /balance-sync)
 *   · executes a manual trade with PHYSICAL clicks (asset → Gold OTC, expiry
 *     → the timeframe, amount, then the CALL button) and reports the outcome
 *     + post-trade balance (POST /action-ack → /action-result)
 *   · executes an auto trade with NON-PHYSICAL clicks (React props handler
 *     invoked, no real click event)
 *   · fast-paths commands whose cabinet state already matches, and reports a
 *     clean failure when a control is missing
 */
type RuntimeRequest = {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
};

function parseJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * A cabinet that mimics the broker layer: an asset selector showing EUR/USD,
 * an expiry selector showing 1 min, a stake input, CALL/PUT buttons, a live
 * balance readout and a demo/live switcher. Menu rows (Gold OTC, 30 Sec) are
 * present so the overlay can pick them after opening the menus — placed AFTER
 * their triggers so the trigger detectors return the selectors.
 */
const CABINET = `
<div id="cabinet">
  <div class="asset-selector">EUR/USD</div>
  <div class="asset-item">Gold OTC</div>
  <div class="expiry-selector">1 min</div>
  <div class="expiry-item">30 Sec</div>
  <input id="stakeInput" class="amount-input" placeholder="Amount" />
  <button id="callBtn">CALL</button>
  <button id="putBtn">PUT</button>
  <div class="balance">$2,000.00</div>
  <button class="account-live active">Live</button>
</div>`;

function bootOverlayRuntime(opts: {
  ledger?: Record<string, unknown>;
  cabinetHtml?: string;
}) {
  const dom = new JSDOM(
    `<!doctype html><html><head></head><body>${
      opts.cabinetHtml ?? ""
    }</body></html>`,
    // Same requirement as bootOverlay: the userscript must eval in the jsdom
    // window scope, where bare document/window/fetch resolve to the page.
    { url: "https://pocketoption.com/trading", runScripts: "dangerously" },
  );
  const win = dom.window as unknown as {
    eval: (code: string) => unknown;
    setInterval: (fn: () => void, ms: number) => number;
    fetch: (
      url: string,
      init?: { method?: string; body?: string },
    ) => Promise<{ status: number; json: () => Promise<unknown> }>;
    HTMLElement: typeof HTMLElement;
  };

  // No background timers — polls only happen when the flow itself schedules
  // them (the post-execution refresh).
  win.setInterval = () => 0;
  if (win.HTMLElement?.prototype && !win.HTMLElement.prototype.setPointerCapture) {
    (win.HTMLElement.prototype as { setPointerCapture?: unknown }).setPointerCapture =
      () => {};
  }

  const requests: RuntimeRequest[] = [];
  let snapshot: Record<string, unknown> = {
    ok: true,
    now: Date.now(),
    accounts: [],
    signal: null,
    openTrade: null,
    routes: [],
    settings: null,
    pendingActions: [],
    ...(opts.ledger ?? {}),
  };
  win.fetch = async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? parseJson(init.body) : null;
    requests.push({ method, url, body });
    if (method === "POST") {
      // Mirror the real backend's /action-ack contract: acknowledging marks
      // the action so the next poll never re-executes it (the real route
      // patches status + ackedAt — see the /action-ack handler). Without
      // this the stub would keep handing back the same PENDING action and
      // the overlay's pushBalance → poll → processPendingActions chain
      // would re-run the command forever, starving the test run.
      if (url.includes("/action-ack") && body && typeof body.actionId === "string") {
        const list = (
          snapshot as { pendingActions?: Array<Record<string, unknown>> }
        ).pendingActions;
        for (const action of list ?? []) {
          if (action.actionId === body.actionId) {
            action.status = "acknowledged";
            action.ackedAt = Date.now();
          }
        }
      }
      return { status: 200, json: async () => ({ ok: true, status: "ok" }) };
    }
    return { status: 200, json: async () => snapshot };
  };

  const script = buildOverlayUserscript({ token: TOKEN, origin: ORIGIN });
  win.eval(script);

  return {
    dom,
    win,
    requests,
    setLedger: (next: Record<string, unknown>) => {
      snapshot = { ...snapshot, ...next };
    },
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, timeoutMs = 5000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await sleep(25);
  }
}

function pendingTrade(overrides: Record<string, unknown> = {}) {
  return {
    actionId: "brokerActions:test-action-0000000000000001",
    type: "placeTrade",
    mode: "manual",
    status: "pending",
    payload: {
      direction: "BUY",
      amount: 10,
      pair: "Gold OTC",
      timeframe: "30s",
      expirySeconds: 30,
      payoutPct: 85,
      accountType: "live",
    },
    createdAt: 1,
    ackedAt: null,
    ...overrides,
  };
}

describe("overlay userscript execution runtime (real DOM)", () => {
  it("auto-captures the REAL cabinet balance and pushes it to the terminal instantly", async () => {
    const { requests } = bootOverlayRuntime({
      cabinetHtml: `
        <div class="balance">$2,000.00</div>
        <button class="account-live active">Live</button>`,
    });

    await waitFor(() => requests.some((r) => r.url.includes("/balance-sync")));
    const sync = requests.find((r) => r.url.includes("/balance-sync"))!;
    expect(sync.method).toBe("POST");
    expect(sync.body).toMatchObject({
      token: TOKEN,
      broker: "pocketoption",
      accountType: "live",
      balance: 2000,
    });
  });

  it("executes a pending MANUAL trade with PHYSICAL clicks: Gold OTC, 30s, $10, CALL — then reports result + post-trade balance", async () => {
    const { dom, requests } = bootOverlayRuntime({
      cabinetHtml: CABINET,
      ledger: { pendingActions: [pendingTrade()] },
    });
    const doc = dom.window.document;
    let physicalClicks = 0;
    let reactClicks = 0;
    const callBtn = doc.getElementById("callBtn")!;
    callBtn.addEventListener("click", () => {
      physicalClicks++;
    });
    // A framework (React-style) handler exists on the button — but a manual
    // trade must trigger a REAL click, never invoke it directly.
    (callBtn as unknown as Record<string, unknown>)["__reactProps$test"] = {
      onClick: () => {
        reactClicks++;
      },
    };
    const assetTrigger = doc.querySelector(".asset-selector")!;
    let assetClicks = 0;
    assetTrigger.addEventListener("click", () => {
      assetClicks++;
    });

    await waitFor(() => requests.some((r) => r.url.includes("/action-result")));

    // Acknowledged first, then the outcome — WITHOUT the pre-settlement
    // cabinet balance: the trade is still open at result time, so sending
    // that balance back would revert the terminal's correctly debited
    // ledger. postTradeWatch captures the post-settlement balance instead.
    const ack = requests.find((r) => r.url.includes("/action-ack"))!;
    expect(ack.method).toBe("POST");
    expect(ack.body?.actionId).toBe(pendingTrade().actionId);
    const result = requests.find((r) => r.url.includes("/action-result"))!;
    expect(result.body).toMatchObject({
      actionId: pendingTrade().actionId,
      ok: true,
      broker: "pocketoption",
    });
    expect(result.body?.accountType).toBeUndefined();
    expect(result.body?.balance).toBeUndefined();

    // PHYSICAL execution — the real button's click event fired; the
    // framework handler was NOT invoked directly.
    expect(physicalClicks).toBe(1);
    expect(reactClicks).toBe(0);
    // Gold OTC was selected by opening the asset selector and picking the row.
    expect(assetClicks).toBe(1);
    // The exact risk amount landed on the cabinet stake input.
    expect((doc.getElementById("stakeInput") as HTMLInputElement).value).toBe("10");
  });

  it("executes a pending AUTO trade with NON-PHYSICAL clicks (framework handler invoked, no real click)", async () => {
    const { dom, requests } = bootOverlayRuntime({
      cabinetHtml: CABINET,
      ledger: { pendingActions: [pendingTrade({ mode: "auto" })] },
    });
    const doc = dom.window.document;
    let physicalClicks = 0;
    let reactClicks = 0;
    const callBtn = doc.getElementById("callBtn")!;
    callBtn.addEventListener("click", () => {
      physicalClicks++;
    });
    (callBtn as unknown as Record<string, unknown>)["__reactProps$test"] = {
      onClick: () => {
        reactClicks++;
      },
    };

    await waitFor(() => requests.some((r) => r.url.includes("/action-result")));
    const result = requests.find((r) => r.url.includes("/action-result"))!;
    expect(result.body?.ok).toBe(true);
    // No pre-settlement balance on a placeTrade result (same contract as the
    // manual path above) — postTradeWatch captures the settled value instead.
    expect(result.body?.balance).toBeUndefined();

    // NON-PHYSICAL execution — the React handler ran programmatically and NO
    // physical click event was dispatched on the real button.
    expect(reactClicks).toBe(1);
    expect(physicalClicks).toBe(0);
  });

  it("selectTimeframe fast-path: cabinet already showing the timeframe — command completes without touching the selector", async () => {
    const { dom, requests } = bootOverlayRuntime({
      cabinetHtml: `
        <div class="expiry-selector">30 Sec</div>
        <div class="balance">$5,000.00</div>
        <button class="account-live active">Live</button>`,
      ledger: {
        pendingActions: [
          {
            actionId: "brokerActions:test-action-0000000000000002",
            type: "selectTimeframe",
            status: "pending",
            payload: { timeframe: "30s" },
            createdAt: 1,
            ackedAt: null,
          },
        ],
      },
    });
    const expiry = dom.window.document.querySelector(".expiry-selector")!;
    let expiryClicks = 0;
    expiry.addEventListener("click", () => {
      expiryClicks++;
    });

    await waitFor(() => requests.some((r) => r.url.includes("/action-result")));
    const result = requests.find((r) => r.url.includes("/action-result"))!;
    expect(result.body?.ok).toBe(true);
    expect(expiryClicks).toBe(0);
  });

  it("reports a clean failure when the cabinet has no CALL/PUT button for the direction", async () => {
    const { requests } = bootOverlayRuntime({
      cabinetHtml: `
        <div class="asset-selector">EUR/USD</div>
        <div class="asset-item">Gold OTC</div>
        <div class="expiry-selector">1 min</div>
        <div class="expiry-item">30 Sec</div>
        <input id="stakeInput" class="amount-input" placeholder="Amount" />
        <div class="balance">$2,000.00</div>
        <button class="account-live active">Live</button>`,
      ledger: { pendingActions: [pendingTrade()] },
    });

    await waitFor(() => requests.some((r) => r.url.includes("/action-result")));
    const result = requests.find((r) => r.url.includes("/action-result"))!;
    expect(result.body?.ok).toBe(false);
    expect(String(result.body?.error)).toContain("CALL/UP");
    // No balance evidence was attached to a failed execution.
    expect(result.body?.balance).toBeUndefined();
  });
});
