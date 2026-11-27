// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeProvider } from "next-themes";
import { ThemeToggle } from "@/components/ThemeToggle";

function renderWithProvider() {
  return render(
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem={false}
      disableTransitionOnChange
    >
      <ThemeToggle />
    </ThemeProvider>,
  );
}

describe("ThemeToggle with the real next-themes provider", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("style");
  });

  it("applies the default dark theme on mount", async () => {
    renderWithProvider();
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
  });

  it("persists the chosen theme to localStorage", async () => {
    renderWithProvider();
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("light")).toBe(true),
    );
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("theme")).toBe("light");
  });

  it("round-trips back to dark", async () => {
    renderWithProvider();
    fireEvent.click(screen.getByRole("button")); // → light
    await waitFor(() =>
      expect(localStorage.getItem("theme")).toBe("light"),
    );
    fireEvent.click(screen.getByRole("button")); // → dark
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("restores a stored theme on a fresh mount", async () => {
    localStorage.setItem("theme", "light");
    renderWithProvider();
    await waitFor(() =>
      expect(document.documentElement.classList.contains("light")).toBe(true),
    );
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
