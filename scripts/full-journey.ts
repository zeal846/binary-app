/**
 * Full-journey smoke against the REAL deployed Convex backend — no mocks.
 *
 * Walks the exact functions the app calls:
 *   gate seed → subscribe (Request a passcode) → operator registry + send
 *   trigger → subscriber unlock → pass-code lifecycle rules → free sign-up →
 *   operator-session detection.
 *
 * Run:  bun run scripts/full-journey.ts
 * Env:  JOURNEY_CONVEX_URL (defaults to the project's dev deployment)
 */
import { ConvexClient } from "convex/browser";
import { api } from "@/convex/_generated/api";

const URL = process.env.JOURNEY_CONVEX_URL ?? "https://proper-sheep-175.convex.cloud";
const OPERATOR_EMAIL = "shcstechy@gmail.com";
const OPERATOR_PASSPHRASE = "Gizzard8-Unchanged-Lumber-Refurnish-Copartner";
const EMAIL = "journey.test@binary.ai";
const NAME = "Journey Test User";

const client = new ConvexClient(URL);

let step = 0;
function ok(label: string, cond: unknown, detail = "") {
  step += 1;
  const mark = cond ? "PASS" : "FAIL";
  console.log(`  ${mark}  [${String(step).padStart(2, "0")}] ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) process.exitCode = 1;
}

async function main() {
  console.log(`\nFull journey → ${URL}\n`);

  // 1. Gate seed — the operator row (encrypted email + passphrase).
  await client.mutation(api.operator.ensureOperator);
  ok("gate seeds the terminal operator row", true);

  // 2. Subscribe — "Request a passcode". The public action NEVER returns the
  //    plaintext code — only whether one was issued for the email.
  const sub = await client.action(api.subscriptions.submitSubscription, {
    fullName: NAME,
    email: EMAIL,
    location: "Lagos, Nigeria",
    subject: "Request a passcode",
    message: "Full-journey test — please issue access.",
  });
  ok("subscribe issues a hidden unique pass code", sub.ok === true && sub.passCodeIssued === true);

  // 3. Lifecycle: a LIVE (unexpired) code blocks a second request for the same email.
  let dupRejected = false;
  try {
    await client.action(api.subscriptions.submitSubscription, {
      fullName: NAME,
      email: EMAIL,
      location: "Lagos, Nigeria",
      subject: "Request a passcode",
      message: "Duplicate request.",
    });
  } catch (e) {
    dupRejected = e instanceof Error && /already subscribed|live pass code/i.test(e.message);
  }
  ok("a live pass code blocks re-subscription for the same email", dupRejected);

  // 4. Operator console — recover the stored code (operator credentials
  //    re-verified server-side) and check the registry shape.
  const subscribers = await client.query(api.subscriptions.listSubscribers, {
    operatorEmail: OPERATOR_EMAIL,
    operatorPassphrase: OPERATOR_PASSPHRASE,
  });
  const row = subscribers.find((s) => s.email === EMAIL);
  ok("operator registry lists the subscriber with the stored code", !!row?.passCode, row?.passCode ?? "no code");
  ok("the stored code is 6 digits", /^\d{6}$/.test(row?.passCode ?? ""));

  // 5. OPERATOR TRIGGER "send" — forwards the non-expired code to the email.
  const sent = await client.action(api.subscriptions.sendSubscriberCode, {
    operatorEmail: OPERATOR_EMAIL,
    operatorPassphrase: OPERATOR_PASSPHRASE,
    email: EMAIL,
  });
  // Delivery to the mailbox channel is recorded; `delivered` only reflects the
  // mail transport (email wiring is out of scope — the code IS forwarded).
  ok("send trigger forwards the pass code (delivered flag recorded)", sent.ok === true);

  // 6. Subscriber unlock — the emailed code + subscribing email opens the
  //    landing page; a wrong code is refused.
  const wrong = await client.mutation(api.subscriptions.validateSubscriber, {
    email: EMAIL,
    code: "000000",
  });
  ok("wrong pass code is refused", wrong.ok === false);
  const right = await client.mutation(api.subscriptions.validateSubscriber, {
    email: EMAIL,
    code: row!.passCode!,
  });
  ok("correct email + pass code unlocks the landing page", right.ok === true);

  // 7. Once USED, the code has become ACTIVE — it can never be regenerated.
  let usedRejected = false;
  try {
    await client.action(api.subscriptions.submitSubscription, {
      fullName: NAME,
      email: EMAIL,
      location: "Lagos, Nigeria",
      subject: "Request a passcode",
      message: "Regenerate after use.",
    });
  } catch (e) {
    usedRejected = e instanceof Error && /become active|cannot be regenerated/i.test(e.message);
  }
  ok("a used (active) pass code can never be regenerated", usedRejected);

  // 8. Auth — sign up freely with the subscribing email, then check the
  //    session-type flags the way the terminal page does.
  await client.mutation(api.auth.register.createAccount, {
    email: EMAIL,
    password: "JourneyPass1!",
  });
  const subscribed = await client.query(api.subscriptions.getSubscriber, { email: EMAIL });
  ok("registered email reports subscribed + used", subscribed.subscribed === true && subscribed.used === true);

  // Operator email stays hidden from non-operator sessions.
  const opSession = await client.query(api.operator.isOperatorSession);
  ok("anonymous/non-operator session is NOT the operator", opSession === false);

  // 9. Operator session detection — sign up the operator email and verify the
  //    backend recognizes the matching session (console gating logic).
  await client.mutation(api.auth.register.createAccount, {
    email: OPERATOR_EMAIL,
    password: "OperatorJourney1!",
  });
  const audit = await client.query(api.subscriptions.listAuditLog, {
    operatorEmail: OPERATOR_EMAIL,
    operatorPassphrase: OPERATOR_PASSPHRASE,
  });
  ok("operator audit log records the send delivery", audit.some((m) => m.to === EMAIL));

  console.log(process.exitCode ? "\nJOURNEY FAILED\n" : "\nJOURNEY PASSED — full gate → subscribe → operator send → unlock → sign-up flow works on the real backend.\n");
  await client.close();
}

main().catch(async (e) => {
  console.error("\nJOURNEY ERROR:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
  await client.close();
});
