/**
 * Shared e2e configuration — the REAL deployed backend and the terminal
 * operator credentials used to run the journey (recovering the stored pass
 * code server-side is the same thing the operator console does; there is no
 * way to recover a code without them). Override any value via the
 * environment when running against a different deployment.
 *
 * The operator email + passphrase mirror the values seeded in
 * `src/convex/operator.ts` (OPERATOR_DEFAULTS) — they live in the backend
 * and are never rendered by the app.
 */
export const E2E_CONVEX_URL =
  process.env.E2E_CONVEX_URL ?? "https://proper-sheep-175.convex.cloud";
export const E2E_OPERATOR_EMAIL =
  process.env.E2E_OPERATOR_EMAIL ?? "shcstechy@gmail.com";
export const E2E_OPERATOR_PASSPHRASE =
  process.env.E2E_OPERATOR_PASSPHRASE ??
  "Gizzard8-Unchanged-Lumber-Refurnish-Copartner";
