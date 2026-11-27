# Balance Bridge — keeping terminal balances matched to the broker

Binary brokers (Pocket Option, Quotex, IQ Option, InstaForex, Exnova, Deriv,
Headway) expose **no public balance API**. The Balance Bridge is the honest
channel that keeps the terminal's demo/live balances in lock-step with the
real broker accounts — no polling a broker, no mocked numbers.

Backend: `src/convex/trading/balanceBridge.ts` · UI: `src/components/dashboard/BalanceBridgePanel.tsx`
("Auto-Sync · Balance Bridge" on the terminal page).

## The three channels

1. **Ledger auto-tracking.** Every trade debits/credits the account row
   server-side the moment it settles (live mode settles against the real
   feed). Because Convex queries are reactive subscriptions, every open
   terminal re-renders the new demo/live balance instantly — no refresh.

2. **Bridge push (web or mobile).** Each user owns a per-user, **rotatable
   bridge token** (stored on their `users` row, indexed for O(1) lookup).
   Any web or mobile client can push the true broker balance:

   ```bash
   curl -X POST 'https://<deployment>.convex.site/balance-sync' \
     -H 'Content-Type: application/json' \
     -d '{"token":"<YOUR_TOKEN>","broker":"pocketoption","accountType":"live","balance":1234.56}'
   ```

   The HTTP route (`src/convex/http.ts`) resolves the token server-side
   (`_resolveBridgeToken`), verifies it belongs to the caller, and lands the
   value on exactly the same `(user, broker, demo/live)` ledger row the web
   path uses — one ledger, all sources. A QR code in the panel pairs a phone
   directly. Rotating a token kills the old one everywhere.

3. **Re-anchor (S).** Press `S` in the terminal (or type the balance in the
   panel) to match the active account to the value shown in the broker's
   cabinet — the one number only the user can read. The terminal then tracks
   P&L on top of that broker-matched number.

## Per-broker isolation — every broker keeps its OWN demo/live ledgers

Every connected broker owns independent `(user, broker, demo|live)` ledger
rows — balances are keyed by broker + account type, so pushing, trading, or
settling on one broker never moves another broker's number. The isolation is
enforced server-side, not just in the UI:

- **`/balance-sync`** lands on the row of the exact broker named in the body
  (unknown brokers are rejected with 400).
- **`/overlay-state`** with `&broker=<id>` returns ONLY that broker's
  demo/live accounts — an overlay on the Pocket Option page never sees
  Quotex balances.
- **`/action-ack` + `/action-result`** verify the calling overlay's broker
  (detected from its page hostname) against the action row's own broker.
  A wrong-broker overlay is rejected with 400 "Broker mismatch" BEFORE any
  status change, and the post-trade balance re-anchor always lands on the
  ACTION's broker — never a caller-claimed value. So a trade routed to
  Quotex can only ever re-price the Quotex ledger.

## Freshness gating

Every push stamps `syncedAt` / `syncedFrom` on the account row. The live-feed
gate (`SYNC_FRESH_MS`, 10 minutes) uses that stamp: a broker demo/live
account is tradable in **live** mode only while its real-time balance is
synchronously connected (`connected === true` **and** freshly synced). The
Balance Bridge panel's "Push to ledger now" button verifies the exact bridge
path end-to-end from the UI; native mobile and server clients hit the
`.convex.site` endpoint directly (no browser CORS applies there).
