# BINARY AI Alerts + Daily Order Budget

## Dashboard alerts (email + Telegram)

Four BINARY AI dashboards are dispatched automatically to the **terminal
operator's stored email** and the **optional Telegram channel**. Nothing is
mocked: every value in each report comes from real backend rows (settled
trades, persisted AI signal cycles, session windows, the economic calendar,
the live gold feed) and every dispatch records its **real per-channel delivery
status** in the `alerts` table (visible in the Terminal Operator Console →
BINARY AI Alerts card).

| Dashboard | Trigger | Content |
|---|---|---|
| **BINARY AI TRADE OUTCOME REPORT** | every real trade settlement (queued in the same transaction as the settle) | asset instrument (e.g. `GOLD OTC [POCKET OPTION]`), account type, trade mode (manual/auto), signal vector (buy/sell), outcome status (win/loss), risk amount, payout, AI confidence, net result, open/settled times + historical session stats (trades, wins/losses, win rate, session P&L) |
| **BINARY AI MARKET SESSION UPDATE** | active-session change, or at most every 6h | market session (Sydney/Tokyo/London/New York) + progress, next open countdown, the **operator's persisted** news-filter + session-gate state, nearest events + halt window, session analytics (trades in window, wins/losses, win rate, P&L, synchronously connected brokers) |
| **BINARY AI MARKET SCORE** | every 30 minutes | trade pair (GOLD OTC), timeframe, overall score + 9 dimensions — trend, news, whales, volume, liquidity, order flow, sentiment, confidence, risk — each 0-100 with its real data source labelled, plus live gold price, today's win rate and synced brokers |
| **BINARY AI STANDBY HOLD** | a real guard (payout/dissent/spike) holds a would-be trade; at most one per 10 min, each guard event alerts at most once | why the machine held (payout guard / dissent guard / volatility spike guard), the signal vector it would have taken, AI consensus, payout vs the guard minimum, board dissent, live volatility, held-at time + session stats, and the explicit `MACHINE IS ON STANDBY — NO TRADE PLACED` state |

## Operator control (BINARY AI Alerts card)

The Terminal Operator Console's **BINARY AI Alerts** card controls dispatch:

- **Per-report toggles** — trade outcome, session update, market score and
  standby hold can each be switched on/off. A disabled kind is recorded as
  `skipped` on both channels (never dropped, never mocked).
- **Send now** — runs the exact pipeline the cron uses: periodic reports
  queue only when their real cadence is due, then every pending row is
  dispatched immediately.

## The session report reflects the operator's REAL gate config

The news-filter and session-gate toggles on the terminal page are persisted to
settings when changed. The **MARKET SESSION UPDATE** reads those persisted
values, so its `News filter` and `Session gate` lines show what the operator
actually set — never a hardcoded assumption.

## Channels (all optional, fallback is automatic)

The mail channel picks the first provider that works, in this order —
**Resend** (`RESEND_API_KEY`, optional `RESEND_FROM`) → **Brevo**
(`BREVO_API_KEY`, optional `BREVO_SENDER_EMAIL`) → the app's secure OTP
channel (works out of the box). A configured provider that fails falls back to
the next channel, so mail is never silently dropped.

Telegram is used only when both keys are present; otherwise the row is
recorded honestly as `skipped`:

- `TELEGRAM_BOT_TOKEN` — bot token from @BotFather
- `TELEGRAM_CHAT_ID` — the channel/chat to post into

Keys go in the project's **Keys/API keys** tab (never in `.env`). No key is
required for the app to work — the defaults are the secure OTP mail channel
and no Telegram.

## Daily order budget

`Daily order budget` on the terminal page (visible to the operator AND every
subscriber — it is the same Trade Execution panel):

- **ON (default)** — the machine holds once today's executions reach the
  budget. The floor is **10** and can be raised to **any higher value** (no
  cap — "10 to infinity").
- **OFF** — unlimited orders today; the budget never blocks an execution.

Enforced server-side in both execution paths (auto non-physical and manual
physical clicks). The `PnlStrip` shows `ordersToday / ∞` while off.
