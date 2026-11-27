/**
 * Real-browser proof of the Terminal Operator Console subscriber-management
 * actions against the REAL deployed backend — no mocks:
 *
 *   - BLOCK a subscriber (code stops unlocking, reason stored server-side)
 *   - UNBLOCK (access restored)
 *   - NEW CODE (fresh 6-digit code replaces the old one; old dies)
 *   - SEND trigger (forwards the non-expired stored code; delivery logged)
 *   - BULK backend trigger (one subscriber at a time, audit-logged)
 *
 * Every action is re-verified server-side with the same queries the app
 * uses (validateSubscriber / listSubscribers / listAuditLog).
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

const A = `ops.a.${Date.now()}@binary.ai`;
const B = `ops.b.${Date.now()}@binary.ai`;
const DASHBOARD_MARKER = "BINARY AI v1";

// Needs both a live deployment and the operator credentials it drives.
test.beforeEach(() => {
  test.skip(!E2E_BACKEND_ENABLED, "E2E_CONVEX_URL is not configured");
  test.skip(
    !E2E_OPERATOR_PASSPHRASE,
    "E2E_OPERATOR_PASSPHRASE is not configured",
  );
});

test("operator console: block, unblock, new code, send + bulk backend trigger", async ({
  page,
}) => {
  const client = new ConvexClient(E2E_CONVEX_URL);
  try {
    // ── Setup: two real subscribers (fresh emails, real codes) ─────────────
    for (const [email, name] of [
      [A, "Operator Actions A"],
      [B, "Operator Actions B"],
    ] as const) {
      await client.action(api.subscriptions.submitSubscription, {
        fullName: name,
        email,
        location: "Lagos, Nigeria",
        subject: "Request a passcode",
        message: "Operator console actions journey.",
      });
    }
    const initial = await client.query(api.subscriptions.listSubscribers, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    const codeA = initial.find((s) => s.email === A)!.passCode!;
    expect(codeA).toMatch(/^\d{6}$/);

    // ── Enter the terminal as the operator (gate → continue as guest) ─────
    await page.goto("/");
    await page.locator("#op-email").fill(E2E_OPERATOR_EMAIL);
    await page.locator("#op-passphrase").fill(E2E_OPERATOR_PASSPHRASE);
    await page.getByRole("button", { name: "Unlock terminal" }).click();
    await expect(page).toHaveURL(/\/landing/);
    await page.goto("/auth");
    await page.getByRole("button", { name: "Continue as guest" }).click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
    await expect(page.getByText(DASHBOARD_MARKER)).toBeVisible({ timeout: 30_000 });

    // Unlock the console with the operator credentials.
    await page.locator("#console-email").fill(E2E_OPERATOR_EMAIL);
    await page.locator("#console-passphrase").fill(E2E_OPERATOR_PASSPHRASE);
    await page.getByRole("button", { name: "Verify & load" }).click();
    await expect(page.getByText(A)).toBeVisible({ timeout: 30_000 });

    const rowA = page.locator("tr").filter({ hasText: A });
    const rowB = page.locator("tr").filter({ hasText: B });

    // ── 1. BLOCK A — code stops unlocking, reason stored server-side ───────
    await rowA.getByRole("button", { name: "Block" }).click();
    await page
      .getByRole("dialog")
      .getByLabel("Reason (optional)")
      .fill("Rule infringement");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Block subscriber" })
      .click();
    await expect(rowA.getByText("Blocked")).toBeVisible({ timeout: 15_000 });
    const blockedTry = await client.mutation(
      api.subscriptions.validateSubscriber,
      { email: A, code: codeA },
    );
    expect(blockedTry.ok, "a blocked code never unlocks").toBe(false);
    expect(blockedTry.blocked).toBe(true);

    // ── 2. UNBLOCK A — the code works again (verified server-side). NOTE:
    //       no successful unlock here — that would mark the code ACTIVE and
    //       correctly forbid regeneration, which step 3 needs to prove. ─────
    await rowA.getByRole("button", { name: "Unblock" }).click();
    await expect(rowA.getByText("Active")).toBeVisible({ timeout: 15_000 });
    const afterUnblock = await client.query(api.subscriptions.listSubscribers, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    const rowAfterUnblock = afterUnblock.find((s) => s.email === A)!;
    expect(rowAfterUnblock.status).toBe("active");
    expect(rowAfterUnblock.used).toBe(false);

    // ── 3. NEW CODE for A — old code dies instantly, new one is 6 digits ───
    await rowA.getByRole("button", { name: "New code" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Generate new code" })
      .click();
    await expect(page.getByText("New pass code issued")).toBeVisible({
      timeout: 15_000,
    });
    const newCode = await page.getByRole("dialog").locator("input").inputValue();
    expect(newCode).toMatch(/^\d{6}$/);
    expect(newCode).not.toBe(codeA);
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();

    const oldCodeTry = await client.mutation(
      api.subscriptions.validateSubscriber,
      { email: A, code: codeA },
    );
    expect(oldCodeTry.ok, "the replaced code no longer unlocks").toBe(false);

    // ── 4. SEND trigger — forwards B's non-expired stored code ─────────────
    await rowB.getByTestId(`send-code-${B}`).click();
    await expect(
      page.getByText(/Pass code (forwarded directly to|queued for)/),
    ).toBeVisible({ timeout: 15_000 });

    // ── 5. BULK backend trigger — every subscriber, one at a time ──────────
    const bulk = await client.action(api.subscriptions.triggerSendPasscodes, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    expect(bulk.ok).toBe(true);
    expect(bulk.total).toBeGreaterThanOrEqual(2);
    expect(bulk.skipped).toBe(0);

    // The audit log records the send trigger + the bulk deliveries for both.
    const audit = await client.query(api.subscriptions.listAuditLog, {
      operatorEmail: E2E_OPERATOR_EMAIL,
      operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
    });
    expect(
      audit.some((m) => m.kind === "subscriber-code" && m.to === A),
      "A's code delivery is logged",
    ).toBe(true);
    expect(
      audit.some((m) => m.kind === "subscriber-code" && m.to === B),
      "B's code delivery is logged",
    ).toBe(true);

    // ── 6. The freshly issued code unlocks the landing page (last — a
    //       successful unlock marks it ACTIVE, which is final). ─────────────
    const newCodeTry = await client.mutation(
      api.subscriptions.validateSubscriber,
      { email: A, code: newCode },
    );
    expect(newCodeTry.ok, "the freshly issued code unlocks").toBe(true);
  } finally {
    for (const email of [A, B]) {
      await client
        .mutation(api.admin.purgeTestData.purgeTestSubscriber, {
          operatorEmail: E2E_OPERATOR_EMAIL,
          operatorPassphrase: E2E_OPERATOR_PASSPHRASE,
          email,
        })
        .catch(() => undefined);
    }
    await client.close();
  }
});
