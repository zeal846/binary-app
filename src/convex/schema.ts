import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { Infer, v } from "convex/values";

export const accountTypeValidator = v.union(
  v.literal("demo"),
  v.literal("live"),
);
export type AccountType = Infer<typeof accountTypeValidator>;

export const directionValidator = v.union(
  v.literal("BUY"),
  v.literal("SELL"),
);
export type Direction = Infer<typeof directionValidator>;

export const voteValidator = v.union(
  v.literal("BUY"),
  v.literal("SELL"),
  v.literal("HOLD"),
);
export type Vote = Infer<typeof voteValidator>;

export const tradeStatusValidator = v.union(
  v.literal("open"),
  v.literal("win"),
  v.literal("loss"),
  // Closed WITHOUT a server-verifiable outcome (no server strike could be
  // captured): the stake was refunded in full, so it is neither a win nor a
  // loss and must never count in win rate / P&L.
  v.literal("void"),
);

export const agentVoteValidator = v.object({
  name: v.string(),
  vote: voteValidator,
  confidence: v.number(), // 0-100
});

export const modeValidator = v.union(v.literal("auto"), v.literal("manual"));
export type Mode = Infer<typeof modeValidator>;

// default user roles. can add / remove based on the project as needed
export const ROLES = {
  ADMIN: "admin",
  USER: "user",
  MEMBER: "member",
} as const;

export const roleValidator = v.union(
  v.literal(ROLES.ADMIN),
  v.literal(ROLES.USER),
  v.literal(ROLES.MEMBER),
);
export type Role = Infer<typeof roleValidator>;

const schema = defineSchema(
  {
    // default auth tables using convex auth.
    ...authTables, // do not remove or modify

    // the users table is the default users table that is brought in by the authTables
    users: defineTable({
      name: v.optional(v.string()), // name of the user. do not remove
      image: v.optional(v.string()), // image of the user. do not remove
      email: v.optional(v.string()), // email of the user. do not remove
      emailVerificationTime: v.optional(v.number()), // email verification time. do not remove
      isAnonymous: v.optional(v.boolean()), // is the user anonymous. do not remove

      role: v.optional(roleValidator), // role of the user. do not remove
      passwordHash: v.optional(v.string()), // scrypt hash set at sign-up (preferred password)
      // Blocked by the terminal operator from the operator console — a
      // blocked sign-up email can no longer sign in (direct-email authorize
      // refuses it) and the forgot-password OTP flow refuses it too.
      accountBlocked: v.optional(v.boolean()),
      // Per-user Balance Bridge token. Lets any web or mobile client push
      // demo/live balances through POST /balance-sync — brokers expose no
      // public balance API, so this is the seamless sync channel both apps
      // call. Rotatable; only the owner can read their own row.
      bridgeToken: v.optional(v.string()),
    })
      .index("email", ["email"]) // index for the email. do not remove or modify
      .index("bridgeToken", ["bridgeToken"]), // O(1) token lookup for the bridge

    // Trading accounts. One row per (user, broker, accountType).
    // Balances are per-broker and per-account-type (demo/live) so the UI
    // always reflects the balance of the connected broker account.
    accounts: defineTable({
      userId: v.id("users"),
      broker: v.string(), // broker id, e.g. "pocketoption"
      brokerLabel: v.string(),
      accountType: accountTypeValidator,
      balance: v.number(),
      initialBalance: v.number(),
      connected: v.boolean(),
      updatedAt: v.number(),
      // Last Balance Bridge push — drives the "synced via …" label and lets
      // every open terminal see when the balance was last matched.
      syncedAt: v.optional(v.number()),
      syncedFrom: v.optional(v.string()), // web | mobile | api | manual
    })
      .index("by_user", ["userId"])
      .index("by_user_broker_type", ["userId", "broker", "accountType"]),

    // Per-user trading configuration.
    settings: defineTable({
      userId: v.id("users"),
      pair: v.string(), // fixed to "Gold OTC" for v1
      broker: v.optional(v.string()), // last selected broker id, e.g. "pocketoption"
      timeframe: v.string(), // 10s | 30s | 1m | 3m | 5m | 10m
      riskAmount: v.number(), // fixed risk per trade (NO martingale), min 1
      mode: modeValidator, // auto | manual
      strategy: v.string(),
      threshold: v.number(), // min AI consensus % to place a trade
      confidenceGate: v.optional(v.number()), // confidence consensus guide gate (70/75/80/85/90) — gates manual + auto executions
      confidenceGuideEnabled: v.optional(v.boolean()), // ON/OFF toggle for the confidence consensus guide — OFF bypasses the gate
      confidenceByBroker: v.optional(v.record(v.string(), v.number())), // per-broker guide memory — each connected broker keeps its own gate
      confidenceByTimeframe: v.optional(v.record(v.string(), v.number())), // per-timeframe guide memory — keyed `${broker}:${timeframe}`, each context keeps its own gate
      running: v.boolean(),
      feedMode: v.string(), // "simulated" | "demo" | "live" market feed
      dailyOrderBudgetEnabled: v.optional(v.boolean()), // daily order budget toggle — ON (default) enforces the limit, OFF = unlimited orders today
      dailyOrderLimit: v.number(), // daily execution budget (floor 3 when ON, adjustable to any higher value)
      // Session gate — hold auto-trades outside the enabled sessions. Persisted
      // so the MARKET SESSION UPDATE report reflects the operator's real config.
      sessionsGateEnabled: v.optional(v.boolean()),
      enabledSessions: v.optional(v.array(v.string())),
      // News filter — hold auto-trades near high-impact releases. Persisted so
      // the session report shows the real halt state, not a hardcoded default.
      newsFilterEnabled: v.optional(v.boolean()),
      minPayout: v.optional(v.number()), // payout guard minimum (%) — hold trades below this
      alertsEnabled: v.optional(v.boolean()), // sounds + guard toasts on/off
      playbackSpeed: v.optional(v.number()), // analytics pipeline playback speed (0.5 | 1 | 2)
      historyModeFilter: v.optional(
        v.union(v.literal("all"), v.literal("auto"), v.literal("manual")),
      ), // trade-history filter — all trades or a single execution mode
      scanMode: v.optional(
        v.union(v.literal("dissemble"), v.literal("ensemble")),
      ), // neural-network scan mode — dissemble is ALWAYS the default for both manual and auto
      maxDissent: v.optional(v.number()), // dissent guard — hold when this % of agent weight opposes the winner
      maxDissentByBroker: v.optional(v.record(v.string(), v.number())), // per-broker dissent memory — each connected broker keeps its own cap
      maxDissentByTimeframe: v.optional(v.record(v.string(), v.number())), // per-timeframe dissent memory — keyed `${broker}:${timeframe}`, each context keeps its own cap
      spikeGuardEnabled: v.optional(v.boolean()), // strike-ahead spike guard — hold entries during live volatility spikes
      spikeVolThreshold: v.optional(v.number()), // live volatility ratio above which the spike guard holds (1.2–2.0)
      boosterEnabled: v.optional(v.boolean()), // Win-Rate Booster master toggle — adaptive weights + band lock + loss-streak breaker
      boosterMinBand: v.optional(
        v.union(v.literal("low"), v.literal("medium"), v.literal("highest")),
      ), // minimum NLP band the machine may execute (low 70 / medium 90 / highest 95)
      pullbackEntryEnabled: v.optional(v.boolean()), // pullback entry — 0.5× retrace limit on 60–300 s expiries (OFF = direct fill at the trigger close)
      quantoraAutoEnabled: v.optional(v.boolean()), // Quantora auto-trade — the app's own Rise/Fall engine is the entry source when ON
      gainzalgoAutoEnabled: v.optional(v.boolean()), // GainzAlgo auto-trade — buy/sell signals from GainzAlgo charts drive entries when ON
      sessionStartAt: v.optional(v.number()), // reset-today anchor — P&L/orders window starts here
      dailyTarget: v.optional(v.number()), // USD — pause bot when session P&L reaches this (0 = off)
      dailyStop: v.optional(v.number()), // USD — pause bot when session P&L hits −this (0 = off)
      reminderDelayMinutes: v.optional(v.number()), // unconfirmed routed-ticket email reminder delay (5–1440 min)
      reminderDelayByBroker: v.optional(v.record(v.string(), v.number())), // per-broker reminder delay override map
      autoRoute: v.optional(v.boolean()), // auto-route every execution to the broker ticket ledger when placed
      updatedAt: v.number(),
    }).index("by_user", ["userId"]),

    // Routed broker tickets — the trade-through leg. Every execution can be
    // routed to the connected broker's cabinet as an exact order ticket; the
    // row persists what was handed to each broker so the operator can audit
    // it and mark it confirmed after placing it in the cabinet. Brokers
    // expose no public trading API, so this is the honest paper trail.
    tradeRoutes: defineTable({
      userId: v.id("users"),
      broker: v.string(), // broker id, e.g. "pocketoption"
      brokerLabel: v.string(),
      pair: v.string(),
      direction: directionValidator,
      amount: v.number(),
      payoutPct: v.number(), // e.g. 85
      expirySeconds: v.number(), // real expiry from the selected timeframe
      routedAt: v.number(),
      confirmedAt: v.optional(v.number()), // set when the operator confirms in the cabinet
      remindedAt: v.optional(v.number()), // last unconfirmed-reminder sent — idempotency guard
    })
      .index("by_user", ["userId"])
      .index("by_user_routed", ["userId", "routedAt"])
      .index("by_routed_at", ["routedAt"]),

    // Trade history. Exactly one open trade at any time.
    trades: defineTable({
      userId: v.id("users"),
      accountId: v.id("accounts"),
      broker: v.string(),
      accountType: accountTypeValidator,
      pair: v.string(),
      direction: directionValidator,
      amount: v.number(),
      payoutPct: v.number(), // e.g. 85
      expirySeconds: v.number(), // real expiry from the selected timeframe
      confidence: v.number(), // AI consensus at entry
      dissent: v.optional(v.number()), // agent-weight share opposing the entry direction (0-100)
      mode: v.optional(modeValidator), // how this trade was executed: auto (non-physical) or manual (physical click)
      entryPrice: v.optional(v.number()), // gold price at entry — the strike the live feed settles against
      entryVolatility: v.optional(v.number()), // live ATR volatility ratio at open — for regime analytics
      exitPrice: v.optional(v.number()), // server-fetched close price at settlement (real-time feeds)
      status: tradeStatusValidator,
      result: v.number(), // net profit: +amount*payout/100 on win, -amount on loss
      openedAt: v.number(),
      settleAt: v.number(), // demo-accelerated settle time
      closedAt: v.optional(v.number()),
      // Why a trade was closed as void (never a market outcome — the stake
      // was refunded because no server-verified outcome existed).
      voidReason: v.optional(v.string()),
    })
      .index("by_user", ["userId"])
      .index("by_user_status", ["userId", "status"])
      .index("by_status_settle", ["status", "settleAt"]) // settlement sweep — due open trades
      .index("by_account", ["accountId"]),

    // Server-owned settlement ledger — the ONLY source of a trade's outcome.
    // The client never supplies `won`: real-time feeds settle against a
    // server-captured strike (`serverEntryPrice`) plus a server-fetched close
    // price, and the synthetic feed settles against `seed`, drawn randomly by
    // the server at placement. Internal only — no public query returns these
    // rows, so a client can neither read nor choose the outcome.
    tradeSettlements: defineTable({
      tradeId: v.id("trades"),
      userId: v.id("users"),
      seed: v.number(), // server-drawn outcome seed (synthetic feed)
      serverEntryPrice: v.optional(v.number()), // server-captured strike (live/demo)
      capturedAt: v.optional(v.number()),
      createdAt: v.optional(v.number()), // retention sweep — settled rows age out
    })
      .index("by_trade", ["tradeId"])
      .index("by_created_at", ["createdAt"]),

    // Audit log of the AI agent votes that produced a signal.
    signals: defineTable({
      userId: v.id("users"),
      tradeId: v.optional(v.id("trades")),
      direction: voteValidator,
      consensus: v.number(),
      agents: v.array(agentVoteValidator),
      timestamp: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_timestamp", ["timestamp"]), // retention sweep — time-based purge

    // Guard holds — would-be auto trades kept on standby (payout guard OR
    // dissent guard). Persisted so blocked setups stay visible across loads.
    guardEvents: defineTable({
      userId: v.id("users"),
      at: v.number(),
      direction: directionValidator,
      consensus: v.number(),
      payout: v.number(),
      minPayout: v.number(),
      /** Why the machine held — payout / dissent / spike guard or booster. */
      reason: v.union(
        v.literal("payout"),
        v.literal("dissent"),
        v.literal("spike"),
        v.literal("booster"),
        v.literal("band"),
      ),
      /** Agent-weight share opposing the winning direction at the hold (0-100). */
      dissent: v.number(),
      /** Live volatility ratio at the hold — meaningful for spike holds. */
      volatility: v.optional(v.number()),
    })
      .index("by_user", ["userId"])
      .index("by_at", ["at"]), // retention sweep — time-based purge

    // Broker execution commands — the Overlay Bridge command queue. When the
    // terminal routes a trade (manual/auto) or re-syncs its trading context
    // (Gold OTC asset / timeframe), a pending command is written here for the
    // broker's overlay userscript to pick up (GET /overlay-state), acknowledge
    // (POST /action-ack) and complete (POST /action-result). The overlay then
    // performs the REAL click on the broker's cabinet — physical clicks for
    // manual trades, non-physical (programmatic) clicks for auto trades — and
    // reports the outcome back, so the terminal and the broker layer stay in
    // step without any mock.
    brokerActions: defineTable({
      userId: v.id("users"),
      broker: v.string(), // broker id, e.g. "pocketoption"
      type: v.union(
        v.literal("placeTrade"),
        v.literal("selectAsset"),
        v.literal("selectTimeframe"),
      ),
      // How the overlay should execute: manual (physical clicks on the real
      // cabinet buttons) or auto (non-physical programmatic clicks).
      mode: v.optional(modeValidator),
      payload: v.object({
        direction: v.optional(directionValidator),
        amount: v.optional(v.number()),
        expirySeconds: v.optional(v.number()),
        payoutPct: v.optional(v.number()),
        pair: v.optional(v.string()),
        timeframe: v.optional(v.string()),
        accountType: v.optional(accountTypeValidator),
      }),
      status: v.union(
        v.literal("pending"),
        v.literal("acknowledged"),
        v.literal("done"),
        v.literal("failed"),
      ),
      error: v.optional(v.string()),
      createdAt: v.number(),
      ackedAt: v.optional(v.number()),
      completedAt: v.optional(v.number()),
    })
      .index("by_user_broker_status", ["userId", "broker", "status"])
      .index("by_user_created", ["userId", "createdAt"])
      .index("by_created_at", ["createdAt"]), // retention sweep — completed/failed command purge

    // Broker connection status. Binary brokers expose no public trading API,
    // so a "connection" = verified sign-in stored in the vault + the broker's
    // cabinet deep link for the user to complete any one-time verification.
    brokerConnections: defineTable({
      userId: v.id("users"),
      broker: v.string(), // broker id, e.g. "pocketoption"
      status: v.union(
        v.literal("connected"),
        v.literal("pending"),
        v.literal("disconnected"),
      ),
      username: v.optional(v.string()),
      vaultRef: v.optional(v.id("credentialVault")),
      connectedAt: v.optional(v.number()),
      health: v.optional(v.string()), // healthy | stale | unknown
      lastCheckedAt: v.optional(v.number()),
      updatedAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_user_broker", ["userId", "broker"]),

    // Persisted signal history — every throttled analysis cycle (heuristic
    // or live) so users can export and audit the machine's decisions.
    signalCycles: defineTable({
      userId: v.id("users"),
      at: v.number(),
      source: v.union(v.literal("heuristic"), v.literal("live")),
      direction: voteValidator,
      consensus: v.number(),
      threshold: v.number(),
      passed: v.boolean(),
      gateway: v.optional(v.string()), // vly | openrouter
      agents: v.array(agentVoteValidator),
      /** Board dissent at this cycle (0-100) — persisted for CSV export. */
      dissent: v.optional(v.number()),
      /** True when the gate cleared but the dissent guard held this entry. */
      dissentHeld: v.optional(v.boolean()),
      /** Live volatility ratio at this cycle — persisted for CSV export. */
      volatility: v.optional(v.number()),
    })
      .index("by_user", ["userId"])
      .index("by_user_time", ["userId", "at"]),

    // Per-user counter for the signal-history vault. The record mutation
    // keeps at most MAX_CYCLES_PER_USER signalCycles rows per user; this
    // singleton tracks the current row count so trimming only reads the few
    // oldest rows on overflow instead of re-scanning the whole history on
    // every insert (that re-scan alone burned the DB-IO budget — every
    // insert read ~1,050 rows). Server-side only; never queried by clients.
    cycleStats: defineTable({
      userId: v.id("users"),
      cycles: v.number(), // current signalCycles row count for this user
    }).index("by_user", ["userId"]),

    // Server-side encrypted credential vault (AES-256-GCM). Only ever written
    // from actions; payloads are never returned to the client.
    credentialVault: defineTable({
      userId: v.id("users"),
      kind: v.string(), // e.g. "broker_password"
      ref: v.string(), // broker id
      payload: v.string(), // iv.tag.ciphertext (base64)
      updatedAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_user_ref", ["userId", "ref"]),

    // Terminal operator singleton — the app's gatekeeper (admin/subscribe
    // page). The operator email + passphrase live ONLY here in the backend;
    // the passphrase is stored AES-256-GCM encrypted and can only be revealed
    // or changed with a dynamic pass code emailed to the stored operator
    // email. Never returned to the client.
    //
    // The operator EMAIL is also hidden: it is stored encrypted
    // (`emailEncrypted`) and only becomes visible inside the operator console
    // for a short window after the operator proves ownership with a dynamic
    // code emailed to it (`emailVisibleUntil`). When the window elapses the
    // email is hidden again; the operator can Change + Update it while the
    // window is open, and the new value is stored encrypted.
    terminalOperator: defineTable({
      email: v.string(), // legacy plaintext mirror (seeded + kept in sync)
      emailEncrypted: v.optional(v.string()), // AES-256-GCM `<iv hex>.<cipher hex>`
      passphraseEncrypted: v.string(), // AES-256-GCM: `<iv hex>.<cipher hex>`
      // Reveal window for the operator email — the email is only returned
      // (read-only) while `Date.now() < emailVisibleUntil`.
      emailVisibleUntil: v.optional(v.number()),
      // SECOND operator default email — stored AES-256-GCM encrypted like the
      // primary (akimprinciples@yahoo.com is seeded). Every operator-bound
      // delivery (subscription info + unique pass codes, desktop activation
      // passwords, dynamic security codes) goes to BOTH default emails
      // simultaneously. Only visible/editable for a short window after the
      // operator proves ownership with an emailed code.
      secondaryEmailEncrypted: v.optional(v.string()),
      secondaryEmailVisibleUntil: v.optional(v.number()),
      // WhatsApp CHANNEL link (primary + fallback) — the clickable WhatsApp
      // logo shown at the top of every page. Encrypted at rest; the operator
      // can edit it after an emailed code. The fallback is used when the
      // primary link fails/expires.
      whatsappChannelUrlEncrypted: v.optional(v.string()),
      whatsappChannelUrlFallbackEncrypted: v.optional(v.string()),
      // WhatsApp CHAT link (wa.me/...) — the delivery channel that receives
      // subscribers' info + unique pass codes + desktop activation passwords
      // alongside the operator emails. Hidden: only visible/editable in the
      // operator console for a short window after an emailed code.
      whatsappChatUrlEncrypted: v.optional(v.string()),
      whatsappChatVisibleUntil: v.optional(v.number()),
      // BINARY AI alert preferences (operator-wide). Each report kind can be
      // toggled on/off; disabled kinds are recorded as skipped, never dropped.
      alertPrefs: v.optional(
        v.object({
          tradeOutcome: v.boolean(),
          sessionUpdate: v.boolean(),
          marketScore: v.boolean(),
          standbyHold: v.boolean(),
        }),
      ),
      // Hidden passphrase for "Continue as guest" — a secret phrase that must
      // be entered before the guest button is clickable. Stored AES-256-GCM.
      guestPassphraseEncrypted: v.optional(v.string()),
      // One-time guest passcode — the fresh code sent to the operator when
      // "Continue as guest" is clicked. Reusable as a second option via operator console.
      guestPasscodeEncrypted: v.optional(v.string()),
      guestPasscodeHash: v.optional(v.string()),
      guestPasscodeVisibleUntil: v.optional(v.number()),
      // Default method for receiving the guest passcode: "popup" (one-time popup code)
      // or "email" (emailed to operator addresses + WhatsApp).
      guestPasscodeMethod: v.optional(v.union(v.literal("popup"), v.literal("email"))),
      updatedAt: v.number(),
    }),

    // Subscription requests. Each email gets exactly ONE unique random pass
    // code that unlocks the subscriber dashboard on the gate page. The code
    // is stored BOTH as a sha-256 hash (fast constant-time validation) AND
    // AES-256-GCM encrypted (so the terminal operator can recover it to
    // block / unblock / change it from the backend). Only the subscriber's
    // EMAIL + pass code are stored here — the full subscription details
    // (name, location, subject, message, payment confirmation) go to the
    // terminal operator's email + the outbound mail log below. The same
    // email is then used for sign-up / sign-in on the auth page.
    subscribers: defineTable({
      email: v.string(),
      passCodeHash: v.string(), // sha-256 hex of the subscriber pass code
      passCodeEncrypted: v.string(), // AES-256-GCM `<iv hex>.<cipher hex>` — the code itself, recoverable server-side
      status: v.union(v.literal("active"), v.literal("blocked")), // operator can block/unblock a pass code
      blockedReason: v.optional(v.string()), // why the operator blocked this subscriber (infringement notes)
      subscribedAt: v.number(),
      codeUpdatedAt: v.number(), // when the pass code was last issued / regenerated
      expiresAt: v.optional(v.number()), // pass code validity window — must be used within 72h of issue
      // When the pass code was FIRST used to unlock the landing page. Once a
      // code has been used it becomes "active": the same email can never be
      // used to generate another unique pass code again.
      usedAt: v.optional(v.number()),
      // Unique permit code — separate from passCode. Auto-generated at random
      // for each subscriber alongside their passCode. Required to access the
      // subscriber's auth page. Same 72h validity window; same lifecycle.
      permitCodeHash: v.optional(v.string()), // sha-256 hex
      permitCodeEncrypted: v.optional(v.string()), // AES-256-GCM
      permitCodeExpiresAt: v.optional(v.number()),
      permitCodeUsedAt: v.optional(v.number()),
      // Broker connection limit — how many broker accounts this subscriber
      // can connect simultaneously. Default 1; operator can increase on request.
      brokerConnectionLimit: v.optional(v.number()),
      // Email OTP — 6-digit code sent after passcode validation for two-factor
      // sign-in. Hashed + time-limited (10 minutes); one-time use.
      otpHash: v.optional(v.string()),
      otpExpiresAt: v.optional(v.number()),
      otpUsedAt: v.optional(v.number()),
      // Live feed daily trade limit — only subscribers are limited on the
      // live feed (simulated + demo are unlimited). Default 10/day;
      // operator can increase on the console.
      liveTradeLimitPerDay: v.optional(v.number()), // default 10
      liveTradesUsedToday: v.optional(v.number()),   // counter, resets daily
      liveTradesResetDate: v.optional(v.string()),    // YYYY-MM-DD of current counter
      // Subscription plan & duration — controls how long the subscriber can
      // use the app. "free" = no expiry (unlimited). Paid plans (1month–1year)
      // start a countdown from the moment the operator assigns the plan;
      // once the expiry date passes, the subscriber's access blocks until
      // they re-subscribe and the operator issues a new plan.
      subscriptionPlan: v.optional(
        v.union(
          v.literal("free"),
          v.literal("1month"),
          v.literal("2month"),
          v.literal("3month"),
          v.literal("4month"),
          v.literal("6month"),
          v.literal("1year"),
        ),
      ),
      subscriptionExpiryAt: v.optional(v.number()), // timestamp when subscription expires (null for free)
      subscriptionStartedAt: v.optional(v.number()), // when current plan was assigned
    }).index("email", ["email"]),

    // Outbound mail log — every pass code / subscription request delivered to
    // the terminal operator's email is recorded here (with delivery status),
    // so nothing sent through the app's mail channel is ever lost. Entries
    // carrying a subscriber's payment-confirmation upload reference the
    // Convex storage object that was emailed as an attachment.
    operatorMailbox: defineTable({
      to: v.string(),
      kind: v.union(
        v.literal("operator-passcode"),
        v.literal("operator-email-code"), // dynamic code emailed to reveal/change the hidden operator email
        v.literal("subscription"),
        v.literal("subscriber-code"), // regenerated / bulk-sent subscriber pass code
        v.literal("subscriber-notice"), // block/unblock notice to the subscriber
        v.literal("route-reminder"), // unconfirmed routed-ticket reminder to its owner
        v.literal("subscription-payment"), // "Send a passcode" — payment receipt awaiting operator review
        v.literal("subscription-issue"), // "Other issues" — plain message to the operator
        v.literal("desktop-download"), // a desktop download request — its activation password emailed to the operator
        v.literal("download-change-code"), // dynamic code emailed to change a download activation password (10s window)
        v.literal("download-activation"), // a desktop app was ACTIVATED by a subscriber — emailed + telegraphed to the operator
        v.literal("download-expiry"), // an unused activation password auto-expired after 72h — emailed + telegraphed to the operator
        v.literal("operator-guest-code"), // fresh code emailed to the operator for each "Continue as guest" click
        v.literal("operator-whatsapp-code"), // code emailed to reveal/edit the hidden WhatsApp chat link
      ),
      subject: v.string(),
      body: v.string(),
      passCode: v.optional(v.string()), // the code that was emailed
      createdAt: v.number(),
      delivered: v.boolean(),
      // Unconfirmed routed-ticket reminder — which tradeRoutes row it belongs
      // to, so the analytics audit card can render a per-ticket timeline.
      routeId: v.optional(v.id("tradeRoutes")),
      // Payment-confirmation upload ("Send a pass code" flow) — the file is
      // stored in Convex storage and emailed to the operator as an attachment.
      attachmentStorageId: v.optional(v.id("_storage")),
      attachmentName: v.optional(v.string()),
      attachmentType: v.optional(v.string()),
      // The subscriber's email for payment rows (the row's `to` is the
      // operator) — the backend confirm trigger uses it to issue + email the
      // pass code directly to the subscriber after payment is confirmed.
      subscriberEmail: v.optional(v.string()),
      // Which download row a `download-change-code` mailbox entry belongs to,
      // so the emailed code can only open the change window for THAT download.
      downloadId: v.optional(v.id("downloads")),
      // Payment-review lifecycle for "subscription-payment" rows: pending →
      // confirmed (pass code issued + emailed to the subscriber), rejected, or
      // deleted (receipt file purged from storage).
      paymentStatus: v.optional(
        v.union(
          v.literal("pending"),
          v.literal("confirmed"),
          v.literal("rejected"),
          v.literal("deleted"),
        ),
      ),
    })
      // Retention sweep — the operator console live-subscribes to this
      // ledger, so the prune cron keeps the table (and every subscription's
      // re-query IO) flat.
      .index("by_created_at", ["createdAt"]),
    // Cartesia how-to narration cache — the gate video's human-voice track.
    // The ~45s script is synthesized ONCE (WAV in Convex storage) and reused
    // for every viewer, so the TTS credit quota only ever burns on an actual
    // script change — never per view. `steps` maps each narration step to its
    // [start, end] seconds inside the track so captions stay in sync.
    narrationCache: defineTable({
      key: v.string(), // "howto"
      scriptHash: v.string(), // sha-256 of `${voice}\u0000${joined script}`
      voiceId: v.string(),
      storageId: v.id("_storage"),
      steps: v.array(
        v.object({ start: v.number(), end: v.number() }),
      ),
      updatedAt: v.number(),
    }).index("by_key_hash", ["key", "scriptHash"]),

    // Desktop downloads — Linux/macOS/Windows launcher packages. Every
    // request generates a DIFFERENT random activation password (AES-256-GCM
    // encrypted — never stored or returned in plaintext) that the operator
    // receives by email and hands to the downloader; the launcher activates
    // against POST /activate before opening the app. The generated launcher
    // file (with the real app + site URLs baked in) is stored in Convex
    // storage so each download is self-contained. Passwords stay decryptable
    // ONLY by the backend (operator console reveal), never exposed to the
    // downloader or the client.
    downloads: defineTable({
      os: v.union(v.literal("linux"), v.literal("macos"), v.literal("windows")),
      // Which entry point issued this launcher: "subscriber" (access-gate
      // subscribe email — activation-password flow), "operator" (operator
      // desktop-apps window with any email, no activation password — the
      // email is also registered for sign-up on the auth page), or "guest"
      // (Continue as guest — no email, no activation password).
      flow: v.optional(
        v.union(v.literal("subscriber"), v.literal("operator"), v.literal("guest")),
      ),
      email: v.optional(v.string()), // requester email (optional)
      passwordEncrypted: v.string(), // AES-256-GCM `<iv hex>.<cipher hex>` — never plaintext
      status: v.union(
        v.literal("issued"),
        v.literal("activated"),
        v.literal("blocked"),
        v.literal("expired"),
      ),
      issuedAt: v.number(),
      activatedAt: v.optional(v.number()),
      // When the operator blocked this launcher — a blocked password can never
      // activate again until unblocked.
      blockedAt: v.optional(v.number()),
      // 72h validity window of the CURRENT password. Every NEW password
      // (issue / update / change / unblock of an unused key) restarts it. A
      // password that is never used to activate within the window is tagged
      // `expired` (lazily on activation + by the hourly cron) and can no
      // longer activate; once a password HAS activated it never expires and
      // stays re-usable for re-runs.
      expiresAt: v.optional(v.number()),
      // When the unused password was tagged expired (72h without activation).
      expiredAt: v.optional(v.number()),
      // Short window (10s) during which the operator — after proving ownership
      // with an emailed change code — can see and edit this activation
      // password. When it elapses the password is hidden/re-encrypted again.
      changeVisibleUntil: v.optional(v.number()),
      // When the operator last changed/updated this activation password.
      passwordChangedAt: v.optional(v.number()),
      operatorNotified: v.boolean(), // whether the activation password was emailed to the operator
      // One-time launcher deep-link token — minted on every successful
      // activation, stored ONLY as a sha-256 hash (never plaintext). The
      // launcher opens `appUrl?launcher=<token>` and the app redeems it to
      // unlock the gate, so the desktop app steps straight into the landing
      // page → auth → terminal flow like the browser version.
      launcherTokenHash: v.optional(v.string()),
      launcherTokenExpiresAt: v.optional(v.number()),
      launcherTokenUsedAt: v.optional(v.number()),
      appUrl: v.string(), // SPA origin the launcher opens (validated http/https)
      siteUrl: v.string(), // Convex site URL the launcher activates against (validated http/https)
      storageId: v.optional(v.id("_storage")), // the generated launcher file
      downloadUrl: v.optional(v.string()), // storage URL for the launcher file
    })
      .index("by_issued_at", ["issuedAt"])
      .index("by_os_status", ["os", "status"])
      .index("by_email_issued", ["email", "issuedAt"])
      .index("by_launcher_token", ["launcherTokenHash"]), // O(1) launcher deep-link lookup
    // NOTE: expiresAt is intentionally NOT indexed — the retention sweep
    // reads expired rows rarely and the table stays small under the 72h
    // password window.

    // Alert dispatch ledger — every BINARY AI dashboard alert (trade outcome
    // report, market session update, market score) that was queued for the
    // operator's email + the Telegram channel is recorded here with the real
    // delivery status of each channel, so nothing sent is ever lost and the
    // operator console can render the actual dispatch history. Rows are
    // written by backend mutations/actions only (never by clients); the cron
    // drains pending rows through the mail channel (Resend/Brevo or the
    // default OTP fallback) and the Telegram Bot API.
    alerts: defineTable({
      userId: v.optional(v.id("users")), // whose activity queued it (trade alerts); periodic alerts have none
      kind: v.union(
        v.literal("trade-outcome"),
        v.literal("session-update"),
        v.literal("market-score"),
        v.literal("standby-hold"),
      ),
      subject: v.string(),
      body: v.string(), // plain-text render (email text + Telegram message)
      html: v.optional(v.string()), // rich email render
      // Opaque per-kind payload (e.g. the active-session signature for
      // session-update cadence comparisons). Never rendered.
      meta: v.optional(v.string()),
      at: v.number(),
      emailStatus: v.union(
        v.literal("pending"),
        v.literal("sent"),
        v.literal("failed"),
        v.literal("skipped"),
      ),
      telegramStatus: v.union(
        v.literal("pending"),
        v.literal("sent"),
        v.literal("failed"),
        v.literal("skipped"),
      ),
      emailDeliveredAt: v.optional(v.number()),
      telegramDeliveredAt: v.optional(v.number()),
      // The Telegram message this row posted to the bot/channel — kept only
      // long enough for the retention job to DELETE it from Telegram again
      // (bots can delete their own messages within 48 hours).
      telegramMessageId: v.optional(v.number()),
      telegramPurgedAt: v.optional(v.number()),
      telegramPurgeAttempts: v.optional(v.number()),
    })
      .index("by_kind_status", ["kind", "emailStatus"])
      .index("by_at", ["at"]),

    /**
     * Latest parsed Telegram signal per user. Singleton rows — at most one
     * per userId. The terminal recompute cycle reads this to feed the
     * TELEGRAM_NLP agent in the ensemble/dissemble consensus.
     */
    telegramSignals: defineTable(
      {
        userId: v.id("users"),
        direction: v.union(
          v.literal("BUY"),
          v.literal("SELL"),
          v.literal("HOLD"),
        ),
        asset: v.optional(v.string()),
        timeframe: v.optional(v.string()),
        expirySeconds: v.optional(v.number()),
        confidence: v.number(),
        matches: v.array(v.string()),
        rawText: v.string(),
        parsedAt: v.number(),
    sourceChannel: v.optional(v.string()),
    sourceMessageId: v.optional(v.number()),
    updatedAt: v.number(),
  })
      .index("by_user", ["userId"])
      .index("by_updated_at", ["updatedAt"]), // retention sweep — stale singleton purge
  },
  {
    schemaValidation: false,
  },
);

export default schema;
