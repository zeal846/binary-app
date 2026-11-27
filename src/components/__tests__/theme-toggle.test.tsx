// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Controllable harness around next-themes: setTheme records the call and
// mutates the shared theme so we can re-render and see the toggle react the
// way the real provider would.
const { themeState, setThemeMock } = vi.hoisted(() => {
  const themeState = { current: "dark" };
  const setThemeMock = vi.fn((t: string) => {
    themeState.current = t;
  });
  return { themeState, setThemeMock };
});

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: themeState.current, setTheme: setThemeMock }),
}));

import { ThemeToggle } from "@/components/ThemeToggle";

// The toggle's label and title describe the mode you would switch TO:
// dark → shows "Light" / "Switch to light mode", light → "Dark" / "Switch to dark mode".
describe("ThemeToggle", () => {
  afterEach(() => {
    cleanup();
    themeState.current = "dark";
    setThemeMock.mockClear();
  });

  it("starts in dark mode showing the light-mode affordance", () => {
    render(<ThemeToggle />);
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "Switch to light mode",
    );
    expect(screen.getByText("Light")).toBeInTheDocument();
    expect(setThemeMock).not.toHaveBeenCalled();
  });

  it("toggles to light, then back to dark", () => {
    const { rerender } = render(<ThemeToggle />);

    // dark → light
    fireEvent.click(screen.getByRole("button"));
    expect(setThemeMock).toHaveBeenCalledWith("light");
    rerender(<ThemeToggle />);
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "Switch to dark mode",
    );
    expect(screen.getByText("Dark")).toBeInTheDocument();

    // light → dark
    fireEvent.click(screen.getByRole("button"));
    expect(setThemeMock).toHaveBeenLastCalledWith("dark");
    rerender(<ThemeToggle />);
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "Switch to light mode",
    );
    expect(screen.getByText("Light")).toBeInTheDocument();
  });

  it("reflects a light theme stored in the provider", () => {
    themeState.current = "light";
    render(<ThemeToggle />);
    expect(screen.getByText("Dark")).toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "Switch to dark mode",
    );
  });
});
