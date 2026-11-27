// @vitest-environment jsdom
/**
 * Account menu browser-check (DOM level).
 *
 * Renders the real terminal page and drives the circle "A" account menu —
 * every shortcut must exist and do its real job: AI settings dialog,
 * deposit/withdraw/open-broker cabinet links, trading history dialog,
 * statistics navigation, the global sound toggle, install-app fallback and
 * the support agent answering from the knowledge base.
 *
 * Mocks are confined to React/Convex INFRASTRUCTURE only (convex/react
 * client, auth, router, sonner) — every component, hook and business rule
 * runs for real. The backend state mock starts the machine PAUSED so the
 * engine loop never races the assertions.
 */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

configure({ asyncUtilTimeout: 5000 });

const navigate = vi.hoisted(() => vi.fn());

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
    trading: { accounts: { list: object }; settings: { get: object } };
    brokers: { catalog: object };
    support: { supportAnswer: object };
  };
  return {
    api,
    accountsList: api.trading.accounts.list,
    settingsGet: api.trading.settings.get,
    catalog: api.brokers.catalog,
    supportAnswer: api.support.supportAnswer,
  };
});

vi.mock("@/convex/_generated/api", () => ({
  api: apiSentinels.api,
  internal: apiSentinels.api,
  components: {},
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: unknown) => {
    if (fn === apiSentinels.accountsList) {
      return [
        { _id: "demo-acc", broker: "pocketoption", accountType: "demo", balance: 50000, initialBalance: 50000 },
        { _id: "live-acc", broker: "pocketoption", accountType: "live", balance: 1000, initialBalance: 1000 },
      ];
    }
    if (fn === apiSentinels.catalog) return [];
    // Backend state: machine starts PAUSED (no background engine trades).
    if (fn === apiSentinels.settingsGet) {
      return { _id: "settings-1", _creationTime: 0, running: false };
    }
    return undefined;
  },
  useMutation: () => async () => ({}),
  // The live support agent: in this environment no gateway is configured, so
  // the action reports failure and the dialog must fall back to the KB.
  useAction: (fn: unknown) => {
    if (fn === apiSentinels.supportAnswer) {
      return async () => ({ ok: false, error: "No AI gateway configured" });
    }
    return async () => [];
  },
  useConvex: () => ({}),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { name: "Tester", email: "tester@binary.ai" },
    signOut: vi.fn(),
  }),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useNavigate: () => navigate,
    Link: ({
      to,
      children,
      ...rest
    }: { to: string; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
  };
});

vi.mock("sonner", () => ({ toast: vi.fn() }));

import Dashboard from "@/pages/Dashboard";
import { toast } from "sonner";

describe("Account menu shortcuts", () => {
  beforeEach(() => {
    // The heavy dashboard render + menu retries need headroom under load.
    vi.setConfig({ testTimeout: 20000, hookTimeout: 15000 });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // Radix menus open on pointerdown; under parallel-worker load the open can
  // occasionally be swallowed by a re-render, so retry until the content is
  // actually visible instead of relying on one lucky event.
  const openMenu = async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Account menu" }),
      );
      try {
        await screen.findByRole("menuitem", { name: "AI settings" }, { timeout: 1200 });
        return;
      } catch {
        // menu didn't open this attempt — fire again
      }
    }
    await screen.findByRole("menuitem", { name: "AI settings" });
  };

  const clickItem = async (name: string | RegExp) => {
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };

  it("lists every shortcut beside the registered email", async () => {
    render(<Dashboard />);
    await openMenu();

    // The registered email is visible in the menu header.
    expect(await screen.findByText("tester@binary.ai")).toBeInTheDocument();

    for (const name of [
      "AI settings",
      "Deposit",
      "Withdraw",
      "Open broker",
      "Trading history",
      "Statistics",
      "Sign out",
      "Sound off", // alerts default on → offers to mute
      "Install the app",
      "Support",
    ]) {
      expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
    }
  });

  it("toggles the global sound switch for all alerts", async () => {
    render(<Dashboard />);
    await clickItem("Sound off");

    // The real toggleAlerts ran: muted toast + the label flips.
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("muted"));
    openMenu();
    expect(await screen.findByRole("menuitem", { name: "Sound on" })).toBeInTheDocument();
  });

  it("opens AI settings with the persisted gate and knobs", async () => {
    render(<Dashboard />);
    await clickItem("AI settings");

    // Scope to the dialog — the dashboard behind it also renders ≥% chips.
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("AI settings")).toBeInTheDocument();
    // The confidence gate buttons render (default 90 highlighted)…
    expect(dialog.getByRole("button", { name: "≥90%" })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "≥70%" })).toBeInTheDocument();
    // …and the gateway + live brain + guards are present.
    expect(dialog.getByText("Live brain")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "auto" })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "openrouter" })).toBeInTheDocument();
    expect(dialog.getByLabelText("Volatility spike guard")).toBeInTheDocument();
  });

  it("opens trading history with the persisted table", async () => {
    render(<Dashboard />);
    await clickItem("Trading history");

    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Trading history")).toBeInTheDocument();
    // The real HistoryTable renders inside the dialog (empty state here).
    expect(dialog.getByText(/No trades yet/)).toBeInTheDocument();
  });

  it("statistics navigates to the analytics page", async () => {
    render(<Dashboard />);
    await clickItem("Statistics");
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/analytics"));
  });

  it("deposit, withdraw and open broker open the active broker's cabinet URLs", async () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    render(<Dashboard />);

    await clickItem("Deposit");
    expect(openSpy).toHaveBeenLastCalledWith(
      "https://pocketoption.com/en/cabinet",
      "_blank",
      "noopener,noreferrer",
    );

    await clickItem("Withdraw");
    expect(openSpy).toHaveBeenLastCalledWith(
      "https://pocketoption.com/en/cabinet/withdrawal",
      "_blank",
      "noopener,noreferrer",
    );

    await clickItem("Open broker");
    expect(openSpy).toHaveBeenLastCalledWith(
      "https://pocketoption.com/en/cabinet",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("support answers known questions from the trained knowledge base", async () => {
    render(<Dashboard />);
    await clickItem("Support");

    // The welcome message seeds the thread.
    expect(await screen.findByText(/trained on the entire terminal/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Ask the support agent"), {
      target: { value: "What is the confidence gate?" },
    });
    fireEvent.click(screen.getByTitle("Send"));

    // Knowledge-base reply (matched intent) with the source tag. The welcome
    // message carries the same tag, so at least one is expected.
    expect(
      await screen.findByText(/Confidence Consensus Guide/),
    ).toBeInTheDocument();
    expect(
      (await screen.findAllByText("Knowledge base")).length,
    ).toBeGreaterThan(0);
  });

  it("support falls back to the knowledge base when the live agent is unavailable", async () => {
    render(<Dashboard />);
    await clickItem("Support");

    fireEvent.change(await screen.findByLabelText("Ask the support agent"), {
      target: { value: "tell me about space weather" },
    });
    fireEvent.click(screen.getByTitle("Send"));

    // The action reports no gateway → the KB fallback answers instead.
    expect(
      await screen.findByText(/I didn't find that in my training/),
    ).toBeInTheDocument();
    expect(
      (await screen.findAllByText("Knowledge base")).length,
    ).toBeGreaterThan(0);
  });

  it("install the app falls back to the browser hint when no prompt is available", async () => {
    render(<Dashboard />);
    await clickItem("Install the app");

    // No beforeinstallprompt in jsdom → the hint toast fires.
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.stringContaining("Add to Home Screen"),
      ),
    );
  });

  it("hides the operator source controls from a subscriber session", async () => {
    render(<Dashboard />);
    await openMenu();

    // Download source code + GitHub sync are operator-only — a subscriber
    // (or any non-operator session) must never see them in the menu.
    expect(
      screen.queryByRole("menuitem", { name: "Download source code" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "GitHub sync" }),
    ).not.toBeInTheDocument();
  });

  it("shows the operator source controls and opens the GitHub sync dialog in an operator session", async () => {
    // The Gate page flags an operator session (sign-in or "Continue as
    // guest") — the dashboard passes it through to the account menu.
    sessionStorage.setItem("binary-ai-operator", "1");
    try {
      render(<Dashboard />);
      await openMenu();

      expect(
        await screen.findByRole("menuitem", { name: "Download source code" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("menuitem", { name: "GitHub sync" }),
      ).toBeInTheDocument();

      // The sync dialog is self-contained: operator credentials + commit
      // message, re-verified server-side before any push.
      fireEvent.click(screen.getByRole("menuitem", { name: "GitHub sync" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByPlaceholderText("Operator email")).toBeInTheDocument();
      expect(dialog.getByPlaceholderText("Operator passphrase")).toBeInTheDocument();
      expect(
        dialog.getByRole("button", { name: "Sync source to GitHub" }),
      ).toBeInTheDocument();
    } finally {
      sessionStorage.removeItem("binary-ai-operator");
    }
  });
});
