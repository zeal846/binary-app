import path from "path";
import { defineConfig } from "vitest/config";

// Config for the on-demand market audits in scripts/. These hit the network and
// take minutes, so they stay out of the normal `npm test` include list.
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    environment: "node",
    include: ["scripts/**/*.audit.test.ts"],
    testTimeout: 600_000,
    hookTimeout: 60_000,
  },
});
