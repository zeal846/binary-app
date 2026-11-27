import { defineApp } from "convex/server";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";

/**
 * Convex app definition — registers the official @convex-dev/rate-limiter
 * component so every mutation/action in this project can enforce REAL
 * server-side rate limits (see src/convex/rateLimiter.ts for the rules and
 * the public entry points that consume them).
 */
const app = defineApp();
app.use(rateLimiter);

export default app;
