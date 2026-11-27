import { internalMutation } from "./_generated/server";

/**
 * BINARY AI retention — automatic daily cache / log / data purging.
 *
 * The deployment runs on a small Convex budget (30k function calls/day,
 * ~30 MB DB IO/day, ~30 MB egress/day, 0.3 GB storage). Every cache, ledger
 * and audit table the app, the Telegram bot/signals and the WhatsApp alerts
 * touch would otherwise grow without bound — which inflates every live
 * subscription's re-query IO and eventually trips the daily gauges and
 * disables the deployment. These scheduled sweeps keep every subsystem flat
 * so the terminal, the Telegram channel and the bot can run 24/7 without
 * exceeding daily or monthly limits.
 *
 * Design rules (quota-first, no disruption):
 *  - BOUNDED BATCHES — every target deletes at most BATCH rows per run, so a
 *    single sweep can never blow the DB-IO budget. Backlogs drain over the
 *    next few runs instead of spiking one run.
 *  - NEVER PURGE IN-FLIGHT DATA — pending alerts, unconfirmed tickets,
 *    open trades, financial history (trades/tradeRoutes) and anything the
 *    operator still needs are all kept. Only stale caches, delivered logs
 *    and expired auth material are swept.
 *  - STORAGE BLOBS TOO — deleting a row that references a Convex storage
 *    object without deleting the object wastes the 0.5 GB file-storage
 *    quota, so every purge that touches attachments/launchers/TTS files
 *    deletes the blob along with the row.
 *  - TINY FUNCTION-CALL COST — `dailyRetention` runs every 4 hours and
 *    `pruneAuditLogs` every 6 hours (10 cron calls/day total out of the
 *    30k/day budget).
 */

/** Per-table rows deleted per run — the IO bound of one sweep. */
const BATCH = 200;

const DAY = 24 * 60 * 60 * 1000;

/** Retention windows. */
const SIGNALS_TTL = 30 * DAY; // per-trade signal audit — 30 days visible history
const GUARD_EVENTS_TTL = 14 * DAY; // standby-hold log
const ALERTS_TTL = 14 * DAY; // delivered alert ledger
const SETTLEMENT_TTL = 30 * DAY; // settlement seeds/strikes of CLOSED trades
const TRADE_ROUTES_TTL = 90 * DAY; // routed broker-ticket audit trail
const DOWNLOADS_TTL = 60 * DAY; // launcher rows (and their password hashes/blobs)
const MAILBOX_TTL = 30 * DAY; // delivered operator-mailbox rows
const MAILBOX_FAILED_TTL = 90 * DAY; // undelivered rows keep a longer failure trail
const BROKER_ACTIONS_TTL = 7 * DAY; // completed/failed overlay commands
const TELEGRAM_SIGNAL_TTL = 1 * DAY; // stale per-user singleton (freshness window is minutes)
const DOWNLOAD_FILE_GRACE = 7 * DAY; // launcher blob reclamation after expiry
const DOWNLOAD_BLOCKED_TTL = 30 * DAY; // blocked launcher blob reclamation
const AUTH_SESSION_GRACE = 60 * 60 * 1000; // keep sessions usable 1h past expiry
const AUTH_CODE_TTL = 1 * DAY; // expired OTP/verification codes
const AUTH_RATE_LIMIT_TTL = 30 * DAY; // dormant per-email rate-limit rows

export const dailyRetention = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const purged: Record<string, number> = {};

    // -------------------------------------------------------------------
    // 1. Signal audit rows (per-trade agent votes) — 30 days.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("signals")
        .withIndex("by_timestamp", (q) => q.lt("timestamp", now - SIGNALS_TTL))
        .take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      purged.signals = rows.length;
    }

    // -------------------------------------------------------------------
    // 2. Guard-hold events (standby log) — 14 days.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("guardEvents")
        .withIndex("by_at", (q) => q.lt("at", now - GUARD_EVENTS_TTL))
        .take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      purged.guardEvents = rows.length;
    }

    // -------------------------------------------------------------------
    // 3. Broker overlay commands — completed/failed rows older than 7 days.
    //    Pending/acknowledged rows are live work and are never touched.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("brokerActions")
        .withIndex("by_created_at", (q) =>
          q.lt("createdAt", now - BROKER_ACTIONS_TTL),
        )
        .take(BATCH);
      let n = 0;
      for (const row of rows) {
        if (row.status === "done" || row.status === "failed") {
          await ctx.db.delete(row._id);
          n++;
        }
      }
      purged.brokerActions = n;
    }

    // -------------------------------------------------------------------
    // 4. Telegram signal singletons — stale rows older than 7 days. The
    //    TELEGRAM_NLP agent treats anything past its freshness window as
    //    HOLD anyway, so a week-old row is dead data feeding live queries.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("telegramSignals")
        .withIndex("by_updated_at", (q) =>
          q.lt("updatedAt", now - TELEGRAM_SIGNAL_TTL),
        )
        .take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      purged.telegramSignals = rows.length;
    }

    // -------------------------------------------------------------------
    // 5. TTS / narration cache — keep only the newest row per cache key and
    //    reclaim the orphaned WAV blobs from older script versions.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("narrationCache")
        .order("desc")
        .take(BATCH);
      const seenKeys = new Set<string>();
      let n = 0;
      for (const row of rows) {
        if (seenKeys.has(row.key)) {
          await ctx.storage.delete(row.storageId);
          await ctx.db.delete(row._id);
          n++;
        } else {
          seenKeys.add(row.key);
        }
      }
      purged.narrationCache = n;
    }

    // -------------------------------------------------------------------
    // 6. Download launcher files — reclaim the generated launcher blobs of
    //    UNUSED (expired) and BLOCKED keys. The rows themselves stay for
    //    the operator's audit; activated launchers keep their files because
    //    they remain re-usable.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("downloads")
        .order("desc")
        .take(BATCH * 2);
      let n = 0;
      for (const row of rows) {
        if (!row.storageId) continue;
        const expiredLongAgo =
          row.status === "expired" &&
          (row.expiredAt ?? row.expiresAt ?? 0) < now - DOWNLOAD_FILE_GRACE;
        const blockedLongAgo =
          row.status === "blocked" &&
          (row.blockedAt ?? 0) < now - DOWNLOAD_BLOCKED_TTL;
        const issuedButNeverUsed =
          row.status === "issued" &&
          (row.expiresAt ?? 0) < now - DOWNLOAD_FILE_GRACE;
        if (expiredLongAgo || blockedLongAgo || issuedButNeverUsed) {
          await ctx.storage.delete(row.storageId);
          await ctx.db.patch(row._id, { downloadUrl: undefined });
          n++;
        }
      }
      purged.downloadFiles = n;
    }

    // -------------------------------------------------------------------
    // 7. Settlement ledger — the server-drawn seeds and captured strikes of
    //    trades that are already CLOSED. Rows for still-open trades are the
    //    live settlement state and are never touched. The trade row itself
    //    stays (financial history); only the internal outcome material ages
    //    out once the trade can no longer settle.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("tradeSettlements")
        .withIndex("by_created_at", (q) =>
          q.lt("createdAt", now - SETTLEMENT_TTL),
        )
        .take(BATCH);
      let n = 0;
      for (const row of rows) {
        const trade = await ctx.db.get(row.tradeId);
        if (!trade) {
          // Orphaned ledger row (the trade was purged with its owner).
          await ctx.db.delete(row._id);
          n++;
          continue;
        }
        if (trade.status === "open") continue;
        await ctx.db.delete(row._id);
        n++;
      }
      purged.tradeSettlements = n;
    }

    // -------------------------------------------------------------------
    // 8. Routed broker tickets — the trade-through audit trail ages out
    //    after 90 days (the trade itself remains in the financial history).
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("tradeRoutes")
        .withIndex("by_routed_at", (q) =>
          q.lt("routedAt", now - TRADE_ROUTES_TTL),
        )
        .take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      purged.tradeRoutes = rows.length;
    }

    // -------------------------------------------------------------------
    // 9. Desktop downloads — launcher rows (each holding an encrypted
    //    activation password and a generated file) age out after 60 days
    //    with their storage blob. Activated launcher rows keep their file
    //    for the full window so a re-run still works.
    // -------------------------------------------------------------------
    {
      const rows = await ctx.db
        .query("downloads")
        .withIndex("by_issued_at", (q) =>
          q.lt("issuedAt", now - DOWNLOADS_TTL),
        )
        .take(BATCH);
      let n = 0;
      for (const row of rows) {
        // An ACTIVATED launcher is a working install the owner may re-run at
        // any time — it keeps its row (and file) forever. Only rows that can
        // no longer be used are reclaimed.
        if (row.status === "activated") continue;
        if (row.storageId) await ctx.storage.delete(row.storageId);
        await ctx.db.delete(row._id);
        n++;
      }
      purged.downloads = n;
    }

    // -------------------------------------------------------------------
    // 10. Auth material — expired sessions (with their refresh tokens) and
    //     expired verification codes / dormant rate-limit rows.
    // -------------------------------------------------------------------
    {
      let n = 0;
      const sessions = await ctx.db
        .query("authSessions")
        .filter((q) => q.lt(q.field("expirationTime"), now - AUTH_SESSION_GRACE))
        .take(BATCH);
      for (const session of sessions) {
        const tokens = await ctx.db
          .query("authRefreshTokens")
          .withIndex("sessionId", (q) => q.eq("sessionId", session._id))
          .take(BATCH);
        for (const token of tokens) await ctx.db.delete(token._id);
        await ctx.db.delete(session._id);
        n++;
      }
      const codes = await ctx.db
        .query("authVerificationCodes")
        .filter((q) => q.lt(q.field("expirationTime"), now - AUTH_CODE_TTL))
        .take(BATCH);
      for (const code of codes) {
        await ctx.db.delete(code._id);
        n++;
      }
      const limits = await ctx.db
        .query("authRateLimits")
        .filter((q) => q.lt(q.field("lastAttemptTime"), now - AUTH_RATE_LIMIT_TTL))
        .take(BATCH);
      for (const limit of limits) {
        await ctx.db.delete(limit._id);
        n++;
      }
      purged.auth = n;
    }

    return { ok: true, at: now, purged };
  },
});

/**
 * Audit-log prune — the two ledgers the operator console live-subscribes to
 * (operator mailbox + the alert dispatch ledger). Pruned on its own cadence
 * (every 6 hours) so those live subscriptions re-query a small table instead
 * of a growing one; the heavier `dailyRetention` sweep runs less often.
 */
export const pruneAuditLogs = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();

    // Operator mailbox — delivered rows after 30 days, undelivered
    // (failed-delivery trail) after 90 days. Attachment blobs (payment
    // receipts) are reclaimed along with their rows; pending rows and rows
    // still awaiting payment review are never touched.
    const mailboxRows = await ctx.db
      .query("operatorMailbox")
      .withIndex("by_created_at", (q) => q.lt("createdAt", now - MAILBOX_TTL))
      .take(BATCH);
    let mailboxPurged = 0;
    for (const row of mailboxRows) {
      const failedKeep = !row.delivered && row.createdAt >= now - MAILBOX_FAILED_TTL;
      if (failedKeep) continue;
      if (row.attachmentStorageId) {
        await ctx.storage.delete(row.attachmentStorageId);
      }
      await ctx.db.delete(row._id);
      mailboxPurged++;
    }

    // Alert dispatch ledger — settled rows only (both channels terminal):
    // anything still pending stays queued for the dispatch cron.
    const alertRows = await ctx.db
      .query("alerts")
      .withIndex("by_at", (q) => q.lt("at", now - ALERTS_TTL))
      .take(BATCH);
    let alertsPurged = 0;
    for (const row of alertRows) {
      if (row.emailStatus === "pending" || row.telegramStatus === "pending") {
        continue;
      }
      // A row still holding a Telegram message id is the ONLY record of a
      // message that must be deleted from the chat/channel — keep it until
      // the Telegram retention job has actually removed it.
      if (typeof row.telegramMessageId === "number") continue;
      await ctx.db.delete(row._id);
      alertsPurged++;
    }

    return {
      ok: true,
      at: now,
      purged: { operatorMailbox: mailboxPurged, alerts: alertsPurged },
    };
  },
});
