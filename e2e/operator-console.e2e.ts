/**
 * Real-browser proof of the Terminal Operator Console visibility rules against
 * the REAL deployed backend — no mocks.
 *
 * The console appears on the terminal page ONLY for the terminal operator:
 *   - "Continue as guest" (anonymous operator session flagged on the gate by
 *     a successful operator email + passphrase unlock), or
 *   - a proper sign-in with the hidden operator email (backend-verified).
 * A subscriber — even one who signed up with their subscribing email — NEVER
 * sees it, and never sees the guest button either.
 *
 * Run:  bun run test:e2e
 */
import { expect, test } from "@playwright/test";
import { ConvexClient } from "convex/browser";
import { api } from "../src/convex/_generated/api";
import {
  E2E_BACKEND_ENABLED,
  E2E_CONVEX_URL,
  E2E_OPERATOR_EMAIL,
  E2E_OPERATOR_PASSPHRASE,
} from "./config";

const CONSOLE_TITLE = "Terminal Operator Console";
const DASHBOARD_MARKER = "BINARY AI v1";
const OP_PASSWORD = "OperatorE2e1!";
const SUB_PASSWORD = "SubscriberE2e1!";

// Needs both a live deployment and the operator credentials it drives.
test.beforeEach(() => {
  test.skip(!E2E_BACKEND_ENABLED, "E2E_CONVEX_URL is not configured");
  test.skip(
    !E2E_OPERATOR_PASSPHRASE,
    "E2E_OPERATOR_PASSPHRASE is not configured",
  );
});

/** Sign in on the auth page with the registered email + password. */
async function signInAs(page: import("@playwright/test").Page, email: string, password: string) {
  await page.goto("/auth");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="password"]').press("Enter");
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
}

/** Create an account on the auth page, then dismiss the congrats popup. */
async function signUpAs(page: import("@playwright/test").Page, email: string, password: string) {
  await page.goto("/auth");
  await page.locator('input[name="signUpEmail"]').fill(email);
  await page.locator('input[name="signUpPassword"]').fill(password);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByText("Congratulations!!!")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Go back to sign in" }).click();
  await expect(page.getByText("Get Started")).toBeVisible();
}

// ── 1. Terminal operator via the gate → "Continue as guest" ────────────────
test("operator guest session sees the console on the terminal page", async ({ page }) => {
  await page.goto("/");
  // Operator unlock on the gate (email + passphrase, verified server-side)
  // flags this browser session for guest entry.
  await page.locator("#op-email").fill(E2E_OPERATOR_EMAIL);
  await page.locator("#op-passphrase").fill(E2E_OPERATOR_PASSPHRASE);
  await page.getByRole("button", { name: "Unlock terminal" }).click();
  await expect(page).toHaveURL(/\/landing/);

  // The auth page offers the operator-only guest entry…
  await page.goto("/auth");
  await expect(
    page.getByRole("button", { name: "Continue as guest" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue as guest" }).click();

  // …and the terminal page shows the console.
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
  await expect(page.getByText(DASHBOARD_MARKER)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(CONSOLE_TITLE)).toBeVisible();
});

// ── 2. Terminal operator signs in properly with the operator email ─────────
test("operator sign-in with the hidden operator email shows the console", async ({
  page,
}) => {
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // Clean start: remove any e2e-created operator account (account-only —
    // the operator's real mailbox/audit history is never touched).
    await client
      .mutation(api.admin.purgeTestData.purgeTestSubscriber, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
        email: E2E_OPERATOR_EMAIL,
        mailbox: false,
      })
      .catch(() => undefined);

    // The terminal operator can sign up freely on the auth page.
    await signUpAs(page, E2E_OPERATOR_EMAIL, OP_PASSWORD);
    await signInAs(page, E2E_OPERATOR_EMAIL, OP_PASSWORD);

    // Backend-verified: the signed-in email matches the hidden operator email.
    await expect(page.getByText(DASHBOARD_MARKER)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(CONSOLE_TITLE)).toBeVisible();
  } finally {
    await client
      .mutation(api.admin.purgeTestData.purgeTestSubscriber, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
        email: E2E_OPERATOR_EMAIL,
        mailbox: false,
      })
      .catch(() => undefined);
    await client.close();
  }
});

// ── 3. Subscriber — signed up with their subscribing email — never sees it ─
test("subscriber never sees the console or the guest button", async ({ page }) => {
  const EMAIL = `sub.${Date.now()}@binary.ai`;
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // Real subscription → recover the code the way the operator console does.
    await client.action(api.subscriptions.submitSubscription, {
      fullName: "Subscriber Journey User",
      email: EMAIL,
      location: "Lagos, Nigeria",
      subject: "Request a passcode",
      message: "Subscriber console-visibility journey.",
    });
    const row = (
      await client.query(api.subscriptions.listSubscribers, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
      })
    ).find((s) => s.email === EMAIL)!;
    expect(row.passCode).toMatch(/^\d{6}$/);

    // Subscriber unlock on the gate clears any operator flag.
    await page.goto("/");
    await page.locator("#sub-email").fill(EMAIL);
    await page.locator("#sub-code").fill(row.passCode!);
    await page.getByRole("button", { name: "Unlock landing" }).click();
    await expect(page).toHaveURL(/\/landing/);

    // No guest entry for subscribers.
    await page.goto("/auth");
    await expect(
      page.getByRole("button", { name: "Continue as guest" }),
    ).toHaveCount(0);

    // Sign up with the subscribing email and enter the terminal.
    await signUpAs(page, EMAIL, SUB_PASSWORD);
    await signInAs(page, EMAIL, SUB_PASSWORD);
    await expect(page.getByText(DASHBOARD_MARKER)).toBeVisible({ timeout: 30_000 });

    // The Terminal Operator Console must NOT appear on a subscriber's page.
    await expect(page.getByText(CONSOLE_TITLE)).toHaveCount(0);
  } finally {
    await client
      .mutation(api.admin.purgeTestData.purgeTestSubscriber, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
        email: EMAIL,
      })
      .catch(() => undefined);
    await client.close();
  }
});
