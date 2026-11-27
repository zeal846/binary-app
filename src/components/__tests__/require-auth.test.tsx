// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Mutable auth state + location so each test can exercise a distinct branch
// of the RequireAuth guard without re-mocking.
const authState = vi.hoisted(() => ({
  isLoading: false,
  isAuthenticated: false,
}));
const locationRef = vi.hoisted(() => ({
  current: { pathname: "/dashboard", search: "" },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    isLoading: authState.isLoading,
    isAuthenticated: authState.isAuthenticated,
  }),
}));

// Mock Navigate as a probe element so tests can assert the exact redirect
// target + replace semantics that react-router would apply.
vi.mock("react-router", () => ({
  Navigate: ({ to, replace }: { to: string; replace?: boolean }) => (
    <div
      data-testid="navigate"
      data-to={to}
      data-replace={replace ? "true" : "false"}
    />
  ),
  useLocation: () => locationRef.current,
}));

import { RequireAuth } from "@/components/RequireAuth";

describe("RequireAuth", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    authState.isLoading = false;
    authState.isAuthenticated = false;
    locationRef.current = { pathname: "/dashboard", search: "" };
  });

  it("shows the loading spinner while auth state resolves", () => {
    authState.isLoading = true;

    const { container } = render(
      <RequireAuth>
        <div>Protected content</div>
      </RequireAuth>,
    );

    // Spinner shell is up, nothing else is rendered yet.
    expect(container.querySelector("main")).not.toBeNull();
    expect(container.querySelector("[class*='animate-spin']")).not.toBeNull();
    expect(screen.queryByText("Protected content")).not.toBeInTheDocument();
    expect(screen.queryByTestId("navigate")).not.toBeInTheDocument();
  });

  it("renders children for an authenticated user", () => {
    authState.isAuthenticated = true;

    render(
      <RequireAuth>
        <div>Protected content</div>
      </RequireAuth>,
    );

    expect(screen.getByText("Protected content")).toBeInTheDocument();
    expect(screen.queryByTestId("navigate")).not.toBeInTheDocument();
  });

  it("redirects a signed-out user to /auth with the current path as returnTo", () => {
    locationRef.current = { pathname: "/dashboard", search: "" };

    render(
      <RequireAuth>
        <div>Protected content</div>
      </RequireAuth>,
    );

    const navigate = screen.getByTestId("navigate");
    expect(navigate).toHaveAttribute("data-to", "/auth?returnTo=%2Fdashboard");
    expect(navigate).toHaveAttribute("data-replace", "true");
    expect(screen.queryByText("Protected content")).not.toBeInTheDocument();
  });

  it("preserves the query string inside returnTo", () => {
    locationRef.current = {
      pathname: "/dashboard",
      search: "?tab=trades&mode=auto",
    };

    render(
      <RequireAuth>
        <div>Protected content</div>
      </RequireAuth>,
    );

    expect(screen.getByTestId("navigate")).toHaveAttribute(
      "data-to",
      "/auth?returnTo=%2Fdashboard%3Ftab%3Dtrades%26mode%3Dauto",
    );
  });

  it("gives the loading state precedence even when authenticated", () => {
    authState.isLoading = true;
    authState.isAuthenticated = true;

    const { container } = render(
      <RequireAuth>
        <div>Protected content</div>
      </RequireAuth>,
    );

    expect(container.querySelector("main")).not.toBeNull();
    expect(screen.queryByText("Protected content")).not.toBeInTheDocument();
    expect(screen.queryByTestId("navigate")).not.toBeInTheDocument();
  });
});
