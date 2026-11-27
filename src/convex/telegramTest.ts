import { action } from "./_generated/server";
import { sendTelegramMessage } from "./alertDispatch";

/**
 * Operator diagnostics — sends a REAL test message through the app's Telegram
 * channel (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID) and returns the actual
 * delivery result. Nothing is mocked: if the channel is not configured the
 * backend honestly reports `delivered: false` + `configured: false`, exactly
 * like every other alert in the pipeline.
 *
 *   npx convex run telegramTest '{}'
 */
export const telegramTest = action({
  args: {},
  handler: async () => {
    const text = [
      "✅ BINARY AI — Telegram channel test",
      "Backend → channel wiring is live.",
    ].join("\n");
    const delivered = await sendTelegramMessage(text);
    return {
      ok: true,
      delivered,
      configured:
        !!process.env.TELEGRAM_BOT_TOKEN && !!process.env.TELEGRAM_CHAT_ID,
    };
  },
});
