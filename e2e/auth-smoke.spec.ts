import { expect, test } from "@playwright/test";

// Gate + landing + auth shells are fully static: they render without a
// backend. The authenticated journeys need live Convex auth to resolve, so
// they only run when E2E_CONVEX_URL points at a real backend (e.g. a CI
// secret).
const hasBackend = !!process.env.E2E_CONVEX_URL;

test.describe("gate → landing → auth funnel", () => {
  test("the gate page renders BEFORE the landing page at /", async ({ page }) => {
    await page.goto("/");

    // Terminal operator + subscriber dashboards (shadcn card titles render as
    // divs — exact text match keeps this unambiguous).
    await expect(
      page.getByText("Terminal Operator", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Subscriber", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByPlaceholder("Terminal operator email"),
    ).toBeVisible();
    await expect(
      page.getByPlaceholder("Terminal operator passphrase"),
    ).toBeVisible();
    await expect(
      page.getByPlaceholder("Email used for subscribing"),
    ).toBeVisible();
    // The uploaded thumbnail with its live SUBSCRIBE NOW button.
    await expect(
      page.getByRole("button", { name: /Open subscribe form/i }),
    ).toBeVisible();
    await expect(page.getByText("ONLINE")).toBeVisible();
    await expect(page.getByText("TRADING")).toBeVisible();
  });

  test("the SUBSCRIBE NOW popup collects the subscription details", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Open subscribe form/i }).click();

    await expect(
      page.getByRole("heading", { name: /Subscribe to the BINARY AI terminal/i }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("Your full name")).toBeVisible();
    await expect(page.getByPlaceholder("name@example.com")).toBeVisible();
    await expect(page.getByPlaceholder("City / country")).toBeVisible();
    await expect(
      page.getByPlaceholder("Subscription interest", { exact: true }),
    ).toBeVisible();
    await expect(page.getByPlaceholder(/^tell us about your subscription interest/i)).toBeVisible();
    await expect(page.getByTestId("subscribe-close")).toBeVisible();
    await expect(page.getByRole("button", { name: /Submit/i })).toBeVisible();
  });

  test("the landing page lives at /landing with its hero and CTAs", async ({ page }) => {
    await page.goto("/landing");

    await expect(
      page.getByRole("heading", { level: 1 }),
    ).toContainText("A 10-agent AI consensus");
    await expect(
      page.getByRole("link", { name: /Launch the terminal/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /See how it works/i }),
    ).toBeVisible();
  });

  test("launch CTA navigates to the auth page (email + password, no guest)", async ({ page }) => {
    await page.goto("/landing");
    await page.getByRole("link", { name: /Launch the terminal/i }).click();

    await expect(page).toHaveURL(/\/auth/);
    await expect(
      page.getByPlaceholder("name@example.com"),
    ).toBeVisible();
    // Second field — the valid password (exact — the sign-up password bar
    // also contains the word "password").
    await expect(page.getByPlaceholder("Password", { exact: true })).toBeVisible();
    // The auth page for a subscriber's access must NOT contain guest access.
    await expect(
      page.getByRole("button", { name: /Continue as Guest/i }),
    ).toHaveCount(0);
  });

  test("unknown routes render the 404 page", async ({ page }) => {
    await page.goto("/does-not-exist");

    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(page.getByText("Page Not Found")).toBeVisible();
  });
});

test.describe("authenticated journeys (needs E2E_CONVEX_URL)", () => {
  test.skip(!hasBackend, "E2E_CONVEX_URL not set — requires a deployed Convex backend");

  test("signed-out visitor to /dashboard is redirected to /auth with returnTo", async ({ page }) => {
    await page.goto("/dashboard");

    await expect(page).toHaveURL(/\/auth\?returnTo=%2Fdashboard/);
    await expect(
      page.getByPlaceholder("name@example.com"),
    ).toBeVisible();
  });

  test("a registered email + password reaches the terminal", async ({ page }) => {
    // Requires a pre-seeded registered account in the E2E backend.
    const email = process.env.E2E_USER_EMAIL;
    const password = process.env.E2E_USER_PASSWORD;
    test.skip(
      !email || !password,
      "E2E_USER_EMAIL / E2E_USER_PASSWORD not set",
    );

    await page.goto("/auth");
    await page.getByPlaceholder("name@example.com").fill(email!);
    await page.getByPlaceholder("Password", { exact: true }).fill(password!);
    await page.getByTitle("Sign in").click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Trade Execution")).toBeVisible();
  });
});
