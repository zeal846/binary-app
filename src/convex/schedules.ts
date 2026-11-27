import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

/**
 * Production schedule — every 5 minutes, remind the owner of any routed
 * broker ticket that has been sitting unconfirmed for over 30 minutes
 * (idempotent via remindedAt; failures are logged in the mailbox).
 */
const crons = cronJobs();

crons.cron(
  "remind-unconfirmed-routes",
  "*/5 * * * *",
  internal.trading.tradeRoutes.remindUnconfirmed,
);

// BINARY AI dashboard alerts — every minute: queue the periodic reports when
// due (market session update on session change / 6h, market score every 30
// min) and drain every pending alert (incl. trade-outcome reports queued by
// the settle mutation) to the operator's email + the Telegram channel.
// Queueing and dispatching are separate scheduled jobs so the queueing cron
// stays free of ctx.runAction references (avoids a circular type in the
// generated api graph).
crons.cron("queue-alerts", "* * * * *", internal.alerts.alertCron);
crons.cron("dispatch-alerts", "* * * * *", internal.alertDispatch.dispatchAlerts);

// Settlement sweep — every 2 minutes, close trades whose terminal never came
// back to settle them (closed tab, lost connection, failed strike capture).
// A trade left open blocks its owner's next entry, so this is the safety net
// behind the client-triggered settlement.
crons.cron(
  "settle-stale-trades",
  "*/2 * * * *",
  internal.trading.settle.settleStale,
  {},
);

// Telegram retention — every hour, DELETE the app's own bot/channel messages
// once they pass the retention window (default 24h, inside Telegram's 48h
// delete limit). Keeps trading data out of the Telegram chat + channel.
crons.cron(
  "telegram-message-purge",
  "41 * * * *",
  internal.telegramRetention.purgeTelegramMessages,
  {},
);

// Desktop activation passwords: every unused key auto-expires 72 hours after
// issue. This hourly sweep tags the stale rows EXPIRED and emails + Telegram-
// notifies the operator once per row. The lazy check inside `_activate`
// enforces the same rule between runs, so an expired key can never activate.
crons.cron(
  "expire-download-passwords",
  "0 * * * *",
  internal.downloads.expireDownloadPasswords,
);

// BINARY AI retention — automatic daily cache / log / data purging so the
// app, the Telegram bot/signals and the WhatsApp alerts stay inside the
// Convex daily + monthly quotas 24/7:
//  - daily-retention (every 4 hours): bounded-batch sweep of the signal
//    audit, guard-hold log, broker command queue, Telegram signal
//    singletons, TTS/narration cache orphans, download launcher blobs and
//    expired auth material. Every 4h drains backlogs 6x faster than nightly
//    while each run stays small enough to keep DB IO flat.
//  - audit-log-prune (every 6 hours): the operator mailbox + alert dispatch
//    ledger that the operator console live-subscribes to.
// Costs 10 function calls/day out of the 30k/day budget.
crons.cron(
  "daily-retention",
  "7 */4 * * *",
  internal.retention.dailyRetention,
);
crons.cron(
  "audit-log-prune",
  "23 */6 * * *",
  internal.retention.pruneAuditLogs,
);

export default crons;
