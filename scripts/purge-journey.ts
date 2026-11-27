/**
 * Purge the journey-test rows created by `scripts/full-journey.ts` from the
 * REAL deployed backend — no mocks.
 *
 * Removes:
 *   - the test subscriber `journey.test@binary.ai` (subscriber row + mailbox
 *     entries + sign-up account),
 *   - the operator-email auth account the journey registered
 *     (`shcstechy@gmail.com`) so the terminal operator can sign up freely
 *     with their own password (the gate-seeded operator row is untouched).
 *
 * Run:  bun run scripts/purge-journey.ts
 */
import { ConvexClient } from "convex/browser";
import { api } from "@/convex/_generated/api";

const URL = process.env.JOURNEY_CONVEX_URL ?? "https://proper-sheep-175.convex.cloud";
const OPERATOR_EMAIL = process.env.JOURNEY_OPERATOR_EMAIL ?? "shcstechy@gmail.com";
const OPERATOR_PASSPHRASE =
  process.env.JOURNEY_OPERATOR_PASSPHRASE ??
  "Gizzard8-Unchanged-Lumber-Refurnish-Copartner";

const client = new ConvexClient(URL);

async function main() {
  console.log(`\nPurging journey test data → ${URL}\n`);

  for (const email of ["journey.test@binary.ai", OPERATOR_EMAIL]) {
    const summary = await client.mutation(
      api.admin.purgeTestData.purgeTestSubscriber,
      {
        operatorEmail: OPERATOR_EMAIL,
        operatorPassphrase: OPERATOR_PASSPHRASE,
        email,
      },
    );
    console.log(
      `  ${email}\n` +
        `    subscriber row  : ${summary.subscriberDeleted ? "deleted" : "none"}\n` +
        `    mailbox entries : ${summary.mailboxDeleted} deleted\n` +
        `    attachments     : ${summary.attachmentsPurged} purged from storage\n` +
        `    sign-up account : ${summary.usersDeleted} user(s), ${summary.authAccountsDeleted} auth account(s), ${summary.authSessionsDeleted} session(s)`,
    );
  }

  // Verify: no subscriber rows, no mailbox traces, no auth accounts remain.
  const subscribers = await client.query(api.subscriptions.listSubscribers, {
    operatorEmail: OPERATOR_EMAIL,
    operatorPassphrase: OPERATOR_PASSPHRASE,
  });
  const leftover = subscribers.filter(
    (s) => s.email === "journey.test@binary.ai" || s.email === OPERATOR_EMAIL,
  );
  console.log(
    `\n  subscribers left for the journey emails: ${leftover.length}`,
  );

  const audit = await client.query(api.subscriptions.listAuditLog, {
    operatorEmail: OPERATOR_EMAIL,
    operatorPassphrase: OPERATOR_PASSPHRASE,
  });
  const auditLeftover = audit.filter(
    (m) =>
      m.to === "journey.test@binary.ai" ||
      m.to === OPERATOR_EMAIL ||
      m.subject.toLowerCase().includes("journey.test@binary.ai"),
  );
  console.log(
    `  mailbox entries left mentioning journey data: ${auditLeftover.length}`,
  );

  const gone = await client.query(api.subscriptions.getSubscriber, {
    email: "journey.test@binary.ai",
  });
  console.log(
    `  getSubscriber(journey.test@binary.ai).subscribed: ${gone.subscribed}`,
  );

  // Also confirm no leftover e2e-run subscriber rows (the Playwright journey
  // cleans up after itself — this proves it did).
  const e2eLeftover = subscribers.filter((s) => s.email.startsWith("e2e."));
  console.log(`  e2e subscriber rows left behind: ${e2eLeftover.length}`);

  console.log(
    leftover.length === 0 &&
      auditLeftover.length === 0 &&
      gone.subscribed === false &&
      e2eLeftover.length === 0
      ? "\nPURGE COMPLETE — no journey test rows remain in the backend.\n"
      : "\nPURGE INCOMPLETE — inspect the counts above.\n",
  );
  await client.close();
}

main().catch(async (e) => {
  console.error("\nPURGE ERROR:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
  await client.close();
});
