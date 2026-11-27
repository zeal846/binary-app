/**
 * Real-browser journey — the "Send a passcode" PAYMENT flow against the REAL
 * deployed backend. No mocks, no simulated data.
 *
 * Flow:
 *   1. The subscriber email is REGISTERED first (the payment path only
 *      accepts already-registered emails) via the real submit action.
 *   2. In the browser: open the subscribe popup, pick "Send a passcode",
 *      and prove the Submit button gates — disabled while the email is
 *      unregistered, disabled until a payment-confirmation file is attached,
 *      enabled only for a registered email + attached receipt.
 *   3. Submit a REAL payment-confirmation file (a real 1x1 PNG uploaded to
 *      Convex storage). The popup confirms the receipt was delivered.
 *   4. Backend: the operator's receipt queue lists it as pending with the
 *      subscriber's email + attachment.
 *   5. Backend CONFIRM TRIGGER (`confirmPayment`): issues the unique pass
 *      code, REPLACES the previously stored one (old code dies), marks the
 *      receipt confirmed, and emails the code directly to the subscriber.
 *   6. Verify the old code no longer unlocks and the new code does.
 *   7. Clean up every trace via the operator-gated purge mutation.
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

// A real 1x1 transparent PNG — a genuine upload through the app's storage.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const EMAIL = `payment.${Date.now()}@binary.ai`;
const FULL_NAME = "Payment Journey User";

// Needs both a live deployment and the operator credentials it drives.
test.beforeEach(() => {
  test.skip(!E2E_BACKEND_ENABLED, "E2E_CONVEX_URL is not configured");
  test.skip(
    !E2E_OPERATOR_PASSPHRASE,
    "E2E_OPERATOR_PASSPHRASE is not configured",
  );
});

test("send a passcode: payment receipt → backend confirm trigger → new code unlocks", async ({
  page,
}) => {
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // ── 1. Register the email (real submit action — the payment path only
    //       accepts already-registered emails). This stores code A. ────────
    const registration = await client.action(api.subscriptions.submitSubscription, {
      fullName: FULL_NAME,
      email: EMAIL,
      location: "Lagos, Nigeria",
      subject: "Request a passcode",
      message: "Registering before paying for the pass code.",
    });
    expect(registration.passCodeIssued).toBe(true);
    const codeBefore = (
      await client.query(api.subscriptions.listSubscribers, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
      })
    ).find((s) => s.email === EMAIL)!.passCode!;

    // ── 2. Browser: the payment popup ─────────────────────────────────────
    await page.goto("/");
    await page
      .locator('[data-testid="gate-thumbnail"]')
      .getByRole("button", { name: /open subscribe form/i })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Full name", { exact: true }).fill(FULL_NAME);
    await dialog.getByLabel("Location", { exact: true }).fill("Lagos, Nigeria");
    await dialog
      .getByLabel("Message", { exact: true })
      .fill("Payment for the BINARY AI pass code — receipt attached.");
    await dialog.getByTestId("sub-subject").selectOption({ label: "Send a passcode" });
    const submit = dialog.getByRole("button", { name: "Submit" });

    // (a) Unregistered email + attached file → Submit stays disabled (the
    //     popup checks registration live via the backend subscriber lookup).
    await dialog.getByLabel("Email address", { exact: true }).fill(`new.${EMAIL}`);
    await dialog.getByTestId("subscribe-file").setInputFiles({
      name: "receipt.png",
      mimeType: "image/png",
      buffer: PNG_1X1,
    });
    await expect(
      dialog.getByText(/This email is not registered yet/i),
    ).toBeVisible();
    await expect(submit).toBeDisabled();

    // (b) Switch to the REGISTERED email → Submit becomes enabled the moment
    //     the backend confirms registration.
    await dialog.getByLabel("Email address", { exact: true }).fill(EMAIL);
    await expect(submit).toBeEnabled({ timeout: 15_000 });
    await expect(
      dialog.getByText(/This email is not registered yet/i),
    ).toHaveCount(0);

    // (c) Remove the file → the receipt requirement disables Submit again.
    await dialog.getByRole("button", { name: "Remove file" }).click();
    await expect(submit).toBeDisabled();
    await expect(
      dialog.getByText(/the Submit button stays disabled until it is attached/i),
    ).toBeVisible();

    // ── 3. Attach a real payment-confirmation file and submit ──────────────
    await dialog.getByTestId("subscribe-file").setInputFiles({
      name: "receipt.png",
      mimeType: "image/png",
      buffer: PNG_1X1,
    });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog.getByText("Payment receipt received!")).toBeVisible({
      timeout: 30_000,
    });
    await dialog.getByRole("button", { name: "Got it" }).click();

    // ── 4. The operator's backend receipt queue shows it as pending ────────
    const receipts = await client.query(api.subscriptions.listPaymentReceipts, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    const receipt = receipts.find((r) => r.subscriberEmail === EMAIL);
    expect(receipt, "payment receipt row exists").toBeTruthy();
    expect(receipt!.paymentStatus).toBe("pending");
    expect(receipt!.attachmentName).toBe("receipt.png");

    // ── 5. Backend CONFIRM TRIGGER — issues the unique code and emails it
    //       directly to the subscriber (code A is replaced) ─────────────────
    const confirmed = await client.action(api.subscriptions.confirmPayment, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
      mailboxId: receipt!.id as never,
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.passCode, "a fresh 6-digit code is issued").toMatch(/^\d{6}$/);
    const codeAfter = confirmed.passCode;
    expect(codeAfter).not.toBe(codeBefore);

    const rowAfter = (
      await client.query(api.subscriptions.listSubscribers, {
        operatorEmail: E2E_OPERATOR_EMAIL,
        operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
      })
    ).find((s) => s.email === EMAIL)!;
    expect(rowAfter.passCode).toBe(codeAfter);

    // ── 6. Lifecycle: the OLD code is dead, the NEW code unlocks ───────────
    const oldCodeTry = await client.mutation(api.subscriptions.validateSubscriber, {
      email: EMAIL,
      code: codeBefore,
    });
    expect(oldCodeTry.ok, "the replaced code no longer unlocks").toBe(false);
    const newCodeTry = await client.mutation(api.subscriptions.validateSubscriber, {
      email: EMAIL,
      code: codeAfter,
    });
    expect(newCodeTry.ok, "the confirmed payment code unlocks the landing page").toBe(true);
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
