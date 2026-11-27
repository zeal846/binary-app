import { defineConfig } from "@playwright/test";

/**
 * Real-browser e2e against the app's actual dev deployment — no mocks.
 *
 * The webServer entry starts Vite (or reuses an already-running dev server on
 * the same port) and the app talks to the same deployed Convex backend it
 * always uses (`VITE_CONVEX_URL` — the project's dev deployment, matching
 * scripts/full-journey.ts). Specs are `.e2e.ts` so the vitest unit suite
 * never picks them up.
 *
 * Run:  bun run test:e2e
 *       bunx playwright test e2e/subscribe-unlock.e2e.ts   (single spec)
 */
const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:5173";

export default defineConfig({
  testDir: "./e2e",
  // `.e2e.ts` journeys need a live backend; `.spec.ts` covers the static
  // render/navigation smoke (the only part CI can run without credentials).
  testMatch: ["**/*.e2e.ts", "**/*.spec.ts"],
  // The journey is inherently sequential — one subscriber, one code, one unlock.
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "bun run dev",
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      // The dev deployment this app talks to — same one the platform preview
      // and scripts/full-journey.ts use. Overridable via the environment.
      VITE_CONVEX_URL:
        process.env.VITE_CONVEX_URL ?? "https://proper-sheep-175.convex.cloud",
    },
  },
});
