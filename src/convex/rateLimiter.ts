import { RateLimiter, HOUR, MINUTE } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";

/**
 * REAL server-side rate limiting — the official Convex rate-limiter
 * component (@convex-dev/rate-limiter, registered in convex.config.ts). Every
 * rule below is enforced inside the backend function itself (never on the
 * client), so a flood from any client is throttled at the server regardless
 * of how many tabs, scripts or scrapers are involved.
 *
 * Rules:
 *  - operatorLogin      — 5 gate unlocks / hour per email (brute-force gate).
 *  - subscriberValidate — 10 pass-code checks / hour per email.
 *  - subscriptionSubmit — 5 subscription form posts / hour per email.
 *  - operatorCode       — 3 operator pass-code / reveal-code emails / hour
 *                         (a singleton — the operator is one person).
 *  - guestCodeRequest   — 5 guest-entry codes / hour (singleton).
 *  - guestCodeVerify    — 10 guest-code attempts / hour (singleton).
 *  - accountCreate      — 10 sign-ups / hour per email.
 *  - activateAttempt    — 10 desktop-activation attempts / minute (token
 *                         bucket — the launcher/CLI retries are throttled).
 *  - balanceSync        — 30 balance pushes / minute per user.
 */
export const rateLimiter = new RateLimiter(components.rateLimiter, {
  operatorLogin: { kind: "fixed window", rate: 5, period: HOUR },
  subscriberValidate: { kind: "fixed window", rate: 10, period: HOUR },
  subscriptionSubmit: { kind: "fixed window", rate: 5, period: HOUR },
  operatorCode: { kind: "fixed window", rate: 3, period: HOUR },
  guestCodeRequest: { kind: "fixed window", rate: 5, period: HOUR },
  guestCodeVerify: { kind: "fixed window", rate: 10, period: HOUR },
  accountCreate: { kind: "fixed window", rate: 10, period: HOUR },
  activateAttempt: {
    kind: "token bucket",
    rate: 10,
    period: MINUTE,
    capacity: 20,
  },
  balanceSync: {
    kind: "token bucket",
    rate: 30,
    period: MINUTE,
    capacity: 60,
  },
});
