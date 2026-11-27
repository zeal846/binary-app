/**
 * Real-browser proof of the simulated/live FEED GATE against the REAL
 * deployed backend — no mocks, no simulated data.
 *
 * Rules (enforced identically client- and server-side):
 *   - SIMULATED feed → only the DEMO account may trade.
 *   - LIVE feed → broker demo/live accounts trade only while their
 *     real-time balances are synchronously connected (fresh syncedAt).
 *
 * The terminal enforces the gate by holding BUY/SELL disabled with an
 * explanation; the moment the condition clears (account switched to demo,
 * or the balance pushed through the Balance Bridge), the buttons enable and
 * a REAL trade opens and settles.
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

const EMAIL = `gate.${Date.now()}@binary.ai`;
const PASSWORD = "FeedGateE2e1!";
const DASHBOARD_MARKER = "BINARY AI v1";

const FEED_LIVE_TITLE = "Stream real XAU/USD gold prices (server polled)";
const GATE_SIM_MSG =
  "The simulated feed only works on the local demo account — switch to the demo account or toggle the live feed.";
const GATE_LIVE_MSG =
  "The live feed needs this broker account's real-time balance synchronously connected — sync it from the terminal (S) before trading it.";

// A live deployment is required; CI without E2E_CONVEX_URL skips the journey.
test.beforeEach(() => {
  test.skip(!E2E_BACKEND_ENABLED, "E2E_CONVEX_URL is not configured");
});

test("feed gate: simulated only on demo, live only when synchronously connected", async ({
  page,
}) => {
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // ── Fresh user: sign up + sign in. The dashboard auto-ensures the
    //    default broker's demo + live accounts (connected, NOT yet synced). ──
    await page.goto("/auth");
    await page.locator('input[name="signUpEmail"]').fill(EMAIL);
    await page.locator('input[name="signUpPassword"]').fill(PASSWORD);
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page.getByText("Congratulations!!!")).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Go back to sign in" }).click();
    await page.locator('input[name="email"]').fill(EMAIL);
    await page.locator('input[name="password"]').fill(PASSWORD);
    await page.locator('input[name="password"]').press("Enter");
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
    await expect(page.getByText(DASHBOARD_MARKER)).toBeVisible({
      timeout: 30_000,
    });

    // BUY/SELL only engage in manual execution.
    await page.getByRole("button", { name: "manual", exact: true }).click();
    const buy = page.locator('[data-direction="BUY"]');
    const sell = page.locator('[data-direction="SELL"]');
    await expect(buy).toBeEnabled();

    // ── 1. SIMULATED feed + LIVE account → held (disabled + explanation) ───
    await page.locator("header").getByRole("button", { name: "live", exact: true }).click();
    await expect(sell).toBeDisabled();
    await expect(page.getByText(GATE_SIM_MSG).first()).toBeVisible();

    // ── 2. SIMULATED feed + DEMO account → a real trade opens ──────────────
    await page.locator("header").getByRole("button", { name: "demo", exact: true }).click();
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect(page.getByText(/Trade opened — BUY/i)).toBeVisible({
      timeout: 15_000,
    });

    // Wait for trade #1 to settle (demo accelerator ~6s) before the live leg.
    await expect(page.getByText(/^(WIN|LOSS) ·/)).toBeVisible({
      timeout: 30_000,
    });
    await expect(buy).toBeEnabled();

    // ── 3. LIVE feed + demo account NOT synchronously connected → held ─────
    await page.getByTitle(FEED_LIVE_TITLE).click();
    await expect(buy).toBeDisabled();
    await expect(page.getByText(GATE_LIVE_MSG).first()).toBeVisible();

    // ── 4. Sync the demo ledger through the Balance Bridge (real push) ─────
    await page.getByRole("button", { name: /Auto-Sync · Balance Bridge/i }).click();
    await page.getByRole("button", { name: "Generate token" }).click();
    await expect(page.getByText(/Bridge token generated/i)).toBeVisible({
      timeout: 15_000,
    });
    await page.getByPlaceholder("Balance, e.g. 2500.00").fill("2500");
    await page.getByRole("button", { name: "Push to ledger now" }).click();
    await expect(page.getByText(/Pushed \$2,500\.00/i)).toBeVisible({
      timeout: 15_000,
    });

    // The gate clears the instant the balance is synchronously connected.
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect(page.getByText(/Trade opened — BUY/i)).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    // Remove the user + every trading row (accounts, trades, settings…).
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
