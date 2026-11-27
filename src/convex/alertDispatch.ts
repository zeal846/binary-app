import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { sendTextEmail } from "./lib/email";
import { sendWhatsAppMessage } from "./lib/whatsapp";

/**
 * Dispatch half of the BINARY AI alert pipeline. The cron (alerts.ts) queues
 * the periodic reports; this module drains every pending row to:
 *   - the terminal operator's stored email (the app's mail channel: Resend →
 *     Brevo → the secure OTP default), and
 *   - the optional Telegram channel (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).
 * Each row records the REAL per-channel delivery status. Kept in its own file
 * so the cron action never performs a same-module `ctx.runAction` reference
 * (which would create a circular type in the generated api graph).
 */

/**
 * Telegram channel (optional — never mocked: skipped when not configured).
 * Exported so the desktop-download lifecycle (activation + expiry
 * notifications) can push to the same app channel the alert pipeline uses.
 *
 * Returns the Bot API result including the posted message id, so the caller
 * can record it and the retention job can DELETE the message from the chat /
 * channel again (Telegram lets a bot delete its own messages for 48 hours).
 */
export async function sendTelegramMessageDetailed(
  text: string,
): Promise<{ sent: boolean; messageId?: number }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { sent: false };
  try {
    // Sanitize for Telegram's HTML parse mode (box-drawing text is safe).
    const safe = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: safe,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: { message_id?: number };
    } | null;
    const messageId = data?.result?.message_id;
    return {
      sent: true,
      messageId: typeof messageId === "number" ? messageId : undefined,
    };
  } catch {
    return { sent: false };
  }
}

/** Boolean-only Telegram send (callers that do not track the message id). */
export async function sendTelegramMessage(text: string): Promise<boolean> {
  return (await sendTelegramMessageDetailed(text)).sent;
}

/**
 * Delete one message this bot posted to the configured chat/channel.
 * `gone` means Telegram reports it already removed or no longer deletable —
 * either way there is nothing left for the retention job to do.
 */
export async function deleteTelegramMessage(
  messageId: number,
): Promise<{ deleted: boolean; gone: boolean }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { deleted: false, gone: false };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
    });
    if (res.ok) return { deleted: true, gone: false };
    const data = (await res.json().catch(() => null)) as {
      description?: string;
    } | null;
    const description = (data?.description ?? "").toLowerCase();
    // Terminal states: the message no longer exists, or Telegram refuses the
    // delete (too old / not an admin anymore). Retrying cannot help.
    const gone =
      description.includes("message to delete not found") ||
      description.includes("message can't be deleted") ||
      description.includes("message identifier is not specified");
    return { deleted: false, gone };
  } catch {
    return { deleted: false, gone: false };
  }
}

/** Drain the pending queue — email to the operator + Telegram, real status. */
export const dispatchAlerts = internalAction({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.runQuery(internal.alerts._unsentAlerts, {});
    if (!rows.length) return { dispatched: 0 };
    const [targets, prefs] = await Promise.all([
      ctx.runQuery(internal.operator._operatorEmails, {}),
      ctx.runQuery(internal.alerts._alertPrefs, {}),
    ]);
    const emails = targets.emails;
    const at = Date.now();
    let dispatched = 0;
    for (const row of rows) {
      // The operator's real preferences — a disabled kind is recorded as
      // skipped on both channels (never dropped, never mocked).
      const enabled =
        (row.kind === "trade-outcome" && prefs.tradeOutcome) ||
        (row.kind === "session-update" && prefs.sessionUpdate) ||
        (row.kind === "market-score" && prefs.marketScore) ||
        (row.kind === "standby-hold" && prefs.standbyHold);
      let emailStatus: "sent" | "failed" | "skipped" = "skipped";
      if (enabled && emails.length > 0) {
        // Every dashboard alert is delivered to ALL default operator emails
        // (primary + secondary) simultaneously.
        let allOk = true;
        for (const to of emails) {
          try {
            await sendTextEmail({ to, subject: row.subject, text: row.body });
          } catch {
            allOk = false;
          }
        }
        emailStatus = allOk ? "sent" : "failed";
      }
      // WhatsApp chat link — best-effort alongside both operator inboxes.
      if (enabled) {
        await sendWhatsAppMessage(`📊 ${row.subject}\n\n${row.body}`);
      }
      let telegramStatus: "sent" | "failed" | "skipped" = "skipped";
      let telegramMessageId: number | undefined;
      if (enabled && process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
        const tg = await sendTelegramMessageDetailed(row.body);
        telegramStatus = tg.sent ? "sent" : "failed";
        telegramMessageId = tg.messageId;
      }
      await ctx.runMutation(internal.alerts._markDispatched, {
        id: row._id,
        emailStatus,
        telegramStatus,
        telegramMessageId,
        at,
      });
      dispatched += 1;
    }
    return { dispatched };
  },
});
