// @vitest-environment jsdom
import { cleanup, configure, render, screen, within } from "@testing-library/react";

// The page runs a 200ms ticker + 250ms engine loop; under parallel-worker
// load give async queries a 5s window so timing never flakes the smoke test.
configure({ asyncUtilTimeout: 5000 });
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The terminal is backed by Convex; in a unit smoke test every query resolves
// to "loading" (undefined → `?? []`) and every mutation/action is a no-op.
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => async () => {},
  useAction: () => async () => [],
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
    useNavigate: () => vi.fn(),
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

import Dashboard from "@/pages/Dashboard";

describe("Dashboard smoke test", () => {
  afterEach(() => {
    cleanup();
    sessionStorage.removeItem("binary-ai-operator");
  });

  it("hides the Terminal Operator Console from a subscriber's terminal page", () => {
    render(<Dashboard />);

    // A subscriber (or signed-in user without the operator email) never sees
    // the console — it only appears on the terminal operator's terminal page.
    // (CardTitle renders a div, so the console is queried by its title text.)
    expect(screen.queryByText("Terminal Operator Console")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Operator email")).not.toBeInTheDocument();
  });

  it("shows the Terminal Operator Console only on the terminal operator's terminal page", () => {
    // The gate page flags this browser session as operator-verified ("Continue
    // as guest" or a proper operator sign-in) — the dashboard honors it.
    sessionStorage.setItem("binary-ai-operator", "1");
    render(<Dashboard />);

    expect(screen.getByText("Terminal Operator Console")).toBeInTheDocument();
  });

  it("renders the terminal chrome and the live-market footer wording", async () => {
    render(<Dashboard />);

    // Top-bar brand mounts.
    expect(screen.getByText("Binary Terminal")).toBeInTheDocument();

    // Core panels mount.
    expect(screen.getByText("Trade Execution")).toBeInTheDocument();
    expect(screen.getByText("Signal Log")).toBeInTheDocument();
    expect(screen.getByText("Today's session")).toBeInTheDocument();

    // Per-mode win-rate surface in the stats row (empty state shows dashes).
    const modeCard = screen.getByText("Win rate by mode").closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    expect(within(modeCard).getByText("Auto")).toBeInTheDocument();
    expect(within(modeCard).getByText("Manual")).toBeInTheDocument();
    expect(within(modeCard).getAllByText("—")).toHaveLength(2);

    // Bottom-right footer wording.
    expect(await screen.findByText("live market data -v1")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Trading binary options carries substantial risk of loss.",
      ),
    ).toBeInTheDocument();

    // App footer line at the extreme bottom.
    expect(screen.getByText("© Powered by SHCS")).toBeInTheDocument();
  });
});
