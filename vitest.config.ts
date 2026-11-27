import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // Pure-logic unit tests run in Node; component tests opt into jsdom with a
    // `// @vitest-environment jsdom` pragma at the top of the test file.
    environment: "node",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx,mjs}"],
    // The jsdom terminal journeys render the whole dashboard and mount timers;
    // on a shared CI runner a single case can exceed the 5s default even
    // though it passes locally. Give real work room instead of shrinking it.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    coverage: {
      // Used by `bun run test:coverage` (CI coverage job). Instrumented via
      // the v8 provider; only source areas with tests are measured so the
      // report reflects real behaviour, not generated/UI-shell plumbing.
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "coverage",
      include: [
        "src/lib/**",
        "src/hooks/**",
        "src/pages/**",
        "src/components/dashboard/**",
        "src/components/analytics/**",
        "src/components/brokers/**",
      ],
      exclude: [
        "src/**/__tests__/**",
        "src/test/**",
        "src/components/ui/**",
        "src/convex/**",
      ],
      // Guard against coverage regressions (baseline 63.6% stmts / 52.1%
      // branch / 58.7% funcs / 64.6% lines — thresholds sit below it so the
      // suite has room to breathe while still failing on real drops).
      thresholds: {
        statements: 55,
        branches: 45,
        functions: 50,
        lines: 55,
      },
    },
  },
});
