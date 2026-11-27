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
const DEFAULT_CONVEX_URL = "https://proper-sheep-175.convex.cloud";

// An explicitly EMPTY E2E_CONVEX_URL (CI without the repository secret)
// disables the backend journeys. Leaving it unset locally still uses the
// default deployment, so `bun run test:e2e` works out of the box.
const rawConvexUrl = process.env.E2E_CONVEX_URL;

/** True when the backend journeys have a deployment to talk to. */
export const E2E_BACKEND_ENABLED = rawConvexUrl !== "";

export const E2E_CONVEX_URL = rawConvexUrl || DEFAULT_CONVEX_URL;

export const E2E_OPERATOR_EMAIL =
  process.env.E2E_OPERATOR_EMAIL || "shcstechy@gmail.com";

// `||` (not `??`): CI passes an empty string for an unset secret, and an
// empty passphrase must mean "not configured", not a valid credential.
export const E2E_OPERATOR_PASSPHRASE =
  process.env.E2E_OPERATOR_PASSPHRASE || process.env.OPERATOR_PASSPHRASE || "";
