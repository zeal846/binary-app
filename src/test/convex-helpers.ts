import { convexTest } from "convex-test";
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import schema from "@/convex/schema";
import type { Doc, Id } from "@/convex/_generated/dataModel";

/**
 * Shared REAL Convex test harness — no mocks.
 *
 * `convexTest(schema, modules)` spins up an actual in-memory Convex backend
 * with the REAL schema (indexes, validators, auth tables) and the REAL
 * function modules from `src/convex/`, so every test below executes the
 * genuine mutations/queries/actions — not fakes. This file lives outside
 * `src/convex/` so Convex never deploys it.
 *
 * `makeTestBackend()` returns:
 *   - `t`      the raw harness (for unauthenticated / internal calls)
 *   - `asUser` a harness bound to a freshly seeded user's identity, so
 *              functions calling `getAuthUserId` see a real signed-in user
 *   - `userId` the seeded user's id
 */
export function makeTestBackend() {
  // Vite resolves this relative to this file (src/test/) → src/convex/**.
  const modules = import.meta.glob("../convex/**/*.*s");
  const t = convexTest(schema, modules);
  // Register the real @convex-dev/rate-limiter component so every function
  // that calls `rateLimiter.limit(...)` executes against the genuine component
  // in tests too (no mock, same rules as production).
  registerRateLimiter(t, "rateLimiter");

  return {
    t,
    /** Seed a real user row and bind a harness to its identity. */
    async asUser() {
      const userId = await t.run((ctx) =>
        ctx.db.insert("users", {
          name: "Tester",
          email: "tester@binary.ai",
          role: "user",
        }),
      );
      // getAuthUserId(ctx) reads ctx.auth.getUserIdentity().subject and uses
      // the part before the divider — so the user's id as subject resolves
      // to the row we just inserted. Real auth path, real lookup.
      return { userId: userId as Id<"users">, harness: t.withIdentity({ subject: userId }) };
    },
    /** Insert an account row directly (arrange step for update paths). */
    async seedAccount(args: {
      userId: Id<"users">;
      broker: string;
      accountType: "demo" | "live";
      balance: number;
      initialBalance?: number;
    }) {
      const accountId = await t.run((ctx) =>
        ctx.db.insert("accounts", {
          userId: args.userId,
          broker: args.broker,
          brokerLabel: args.broker.toUpperCase(),
          accountType: args.accountType,
          balance: args.balance,
          initialBalance: args.initialBalance ?? args.balance,
          connected: true,
          updatedAt: Date.now(),
        }),
      );
      return accountId as Id<"accounts">;
    },
  };
}

export type TestUser = {
  userId: Id<"users">;
  harness: ReturnType<ReturnType<typeof makeTestBackend>["t"]["withIdentity"]>;
};

export type { Doc };
