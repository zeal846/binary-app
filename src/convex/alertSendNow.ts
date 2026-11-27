import { internal } from "./_generated/api";
import { action } from "./_generated/server";

/**
 * "Send now" — the operator console button. Queues the periodic reports
 * (session update + market score, only when due on their real cadence) and
 * immediately dispatches every pending alert (including trade-outcome and
 * standby-hold reports) to the operator email + Telegram. Runs the same real
 * pipeline the cron uses — nothing here is simulated.
 */
export const sendNow = action({
  args: {},
  handler: async (ctx): Promise<{ queued: boolean; dispatched: number }> => {
    await ctx.runAction(internal.alerts.alertCron);
    const res = await ctx.runAction(internal.alertDispatch.dispatchAlerts);
    return { queued: true, dispatched: res.dispatched };
  },
});
