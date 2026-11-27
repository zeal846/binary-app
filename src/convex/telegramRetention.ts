import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { deleteTelegramMessage } from "./alertDispatch";

/**
 * Telegram retention — automatic removal of the messages the app posted to
 * the operator's Telegram bot chat AND the Telegram channel.
 *
 * Every dispatched alert records the Bot API `message_id` it created. This
 * hourly job asks the Bot API to DELETE those messages once they are older
 * than the retention window, so the chat and the channel never accumulate the
 * app's trading data (outcomes, balances, session reports) indefinitely.
 *
 * Hard limits of the Bot API, handled honestly:
 *   - a bot may delete its own messages only within 48 hours of posting, so
 *     the window is clamped to 47h and messages are purged well inside it
 *     (default 24h, override with TELEGRAM_RETENTION_HOURS);
 *   - a message that Telegram reports as already gone / no longer deletable
 *     is recorded as purged and never retried;
 *   - a transient failure is retried on the next run, and after MAX_ATTEMPTS
 *     the id is released so a dead message can never wedge the queue.
 *
 * When Telegram is not configured (no TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)
 * nothing is attempted and the run reports `configured: false` — the same
 * honest "skipped, never mocked" contract the alert pipeline uses.
 */

const MAX_ATTEMPTS = 5;
const BATCH = 20;
const HOUR = 60 * 60 * 1000;

/** Retention window for posted Telegram messages, clamped to the 48h limit. */
function retentionMs(): number {
  const raw = Number(process.env.TELEGRAM_RETENTION_HOURS);
  const hours = Number.isFinite(raw) && raw > 0 ? raw : 24;
  return Math.min(Math.max(hours, 1), 47) * HOUR;
}

export const purgeTelegramMessages = internalAction({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const configured = !!(
      process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID
    );
    if (!configured) {
      return { ok: true, configured: false, deleted: 0, released: 0, retry: 0 };
    }
    const at = Date.now();
    const before = at - retentionMs();
    const rows = await ctx.runQuery(internal.alerts._liveTelegramMessages, {
      before,
      limit: Math.min(Math.max(limit ?? BATCH, 1), 50),
    });

    let deleted = 0;
    let released = 0;
    let retry = 0;
    for (const row of rows) {
      const res = await deleteTelegramMessage(row.messageId);
      const attempts = row.attempts + 1;
      if (res.deleted) {
        deleted += 1;
        await ctx.runMutation(internal.alerts._markTelegramPurged, {
          id: row.id,
          deleted: true,
          attempts,
          at,
        });
        continue;
      }
      if (res.gone || attempts >= MAX_ATTEMPTS) {
        // Nothing left to delete (or nothing to gain by retrying) — release
        // the id so the row can age out normally.
        released += 1;
        await ctx.runMutation(internal.alerts._markTelegramPurged, {
          id: row.id,
          deleted: true,
          attempts,
          at,
        });
        continue;
      }
      retry += 1;
      await ctx.runMutation(internal.alerts._markTelegramPurged, {
        id: row.id,
        deleted: false,
        attempts,
        at,
      });
    }

    return { ok: true, configured: true, deleted, released, retry };
  },
});
