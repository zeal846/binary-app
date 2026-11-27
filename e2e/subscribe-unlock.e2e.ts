/**
 * Real-browser journey — gate → subscribe → unlock — against the REAL
 * deployed backend. No mocks, no simulated data.
 *
 * Flow driven in a real Chromium:
 *   1. Open the gate page (the page before the landing page).
 *   2. Click the thumbnail's SUBSCRIBE NOW → the subscription popup opens.
 *   3. Fill the form, pick "Request a passcode" and submit. The popup
 *      confirms a unique pass code was issued — and the plaintext code is
 *      NEVER exposed to the browser (the API returns only `passCodeIssued`).
 *   4. Recover the stored code server-side with the operator credentials
 *      (exactly what the operator console does to read / send a code).
 *   5. Prove the code never reached the DOM, then unlock the landing page
 *      with the subscribing email + pass code in the Subscriber dashboard.
 *   6. Verify server-side that the code became ACTIVE (used) and that the
 *      same email can NEVER generate another code.
 *   7. Clean up every trace of the run via the operator-gated purge
 *      mutation, so the dev backend stays clean.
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

// A fresh email per run — each journey must start from a brand-new identity.
const EMAIL = `e2e.${Date.now()}@binary.ai`;
const FULL_NAME = "E2E Journey User";

// Needs both a live deployment and the operator credentials it drives.
test.beforeEach(() => {
  test.skip(!E2E_BACKEND_ENABLED, "E2E_CONVEX_URL is not configured");
  test.skip(
    !E2E_OPERATOR_PASSPHRASE,
    "E2E_OPERATOR_PASSPHRASE is not configured",
  );
});

test("gate → subscribe (Request a passcode) → operator code → unlock the landing page", async ({
  page,
}) => {
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // ── 1. The gate page (sits before the landing page) ────────────────────
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1 }),
    ).toContainText("Unlock the");
    await expect(page.getByText("OPERATOR · SUBSCRIBER ACCESS GATE")).toBeVisible();

    // ── 2. Open the subscription popup from the thumbnail ──────────────────
    // The thumbnail's pill has aria-label "Open subscribe form" (its visible
    // text is SUBSCRIBE NOW) — locate it by the accessible name.
    await page
      .locator('[data-testid="gate-thumbnail"]')
      .getByRole("button", { name: /open subscribe form/i })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("heading", { name: /subscribe to the binary ai terminal/i }),
    ).toBeVisible();

    // ── 3. "Request a passcode" flow ───────────────────────────────────────
    await dialog.getByLabel("Full name", { exact: true }).fill(FULL_NAME);
    await dialog.getByLabel("Email address", { exact: true }).fill(EMAIL);
    await dialog.getByLabel("Location", { exact: true }).fill("Lagos, Nigeria");
    await dialog
      .getByTestId("sub-subject")
      .selectOption({ label: "Request a passcode" });
    await dialog
      .getByLabel("Message", { exact: true })
      .fill("Real-browser journey test — please issue access.");

    await dialog.getByRole("button", { name: "Submit" }).click();

    // The backend action mails the operator (via the app's secure channel)
    // and persists the subscriber row; the popup then confirms the request.
    await expect(dialog.getByText("Subscription received!")).toBeVisible({
      timeout: 30_000,
    });
    // The code is shown masked — never the plaintext.
    await expect(dialog.getByText("••••••")).toBeVisible();

    // ── 4. Recover the stored code like the operator console does ──────────
    const subscribers = await client.query(api.subscriptions.listSubscribers, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    const row = subscribers.find((s) => s.email === EMAIL);
    expect(row, "subscriber row must exist for the new email").toBeTruthy();
    expect(row!.passCode, "a 6-digit code is stored server-side").toMatch(
      /^\d{6}$/,
    );
    const passCode = row!.passCode!;

    // ── 5. The code never reached the browser ──────────────────────────────
    await expect(page.locator("body")).not.toContainText(passCode);

    // Close the popup, then unlock with the subscribing email + pass code.
    await dialog.getByRole("button", { name: "Got it" }).click();
    await expect(dialog).toBeHidden();

    await page.getByLabel("Subscribing email address", { exact: true }).fill(EMAIL);
    await page.getByLabel("Pass code", { exact: true }).fill(passCode);
    await page.getByRole("button", { name: "Unlock landing" }).click();

    // The gate navigates to the landing page.
    await expect(page).toHaveURL(/\/landing$/);
    await expect(
      page.getByRole("heading", { level: 1 }),
    ).toContainText("A 10-agent AI consensus");

    // ── 6. The code is now ACTIVE — never regenerable for this email ───────
    const after = await client.query(api.subscriptions.getSubscriber, {
      email: EMAIL,
    });
    expect(after.subscribed).toBe(true);
    expect(after.used, "using a code marks it active").toBe(true);

    let regenerationRejected = false;
    try {
      await client.action(api.subscriptions.submitSubscription, {
        fullName: FULL_NAME,
        email: EMAIL,
        location: "Lagos, Nigeria",
        subject: "Request a passcode",
        message: "Regenerate after use.",
      });
    } catch (e) {
      regenerationRejected =
        e instanceof Error &&
        /become active|cannot be regenerated/i.test(e.message);
    }
    expect(
      regenerationRejected,
      "a used (active) pass code can never be regenerated",
    ).toBe(true);
  } finally {
    // ── 7. Clean up every trace of this run from the real backend ──────────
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
