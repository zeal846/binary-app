// ---------------------------------------------------------------------------
// BINARY AI Support — knowledge base
//
// The support agent is trained on how the ENTIRE app works. Every capability
// below mirrors the real terminal (brokers, balances, trade modes, timeframes,
// confidence gate, standby, risk minimum, sound, history, statistics, install,
// account menu, balance bridge, trade-through reminders, session limits, the
// live brain and the agent ensemble). This module is pure — no DOM, no
// network, no state — so the agent answers instantly, for free, and is
// trivially testable with zero mocks. Open-ended questions the KB can't match
// are handed to the live AI agent (convex supportAnswer) by the dialog.
// ---------------------------------------------------------------------------

export interface SupportTopic {
  id: string;
  title: string;
  keywords: string[];
  answer: string;
}

export interface SupportAnswer {
  topicId: string | null;
  title: string;
  answer: string;
  matched: boolean;
}

/** Quick-start chips shown in the support dialog. */
export const SUPPORT_SUGGESTIONS: string[] = [
  "Which brokers can I connect?",
  "How do demo and live balances stay real?",
  "What do auto and manual mode do?",
  "What is the confidence gate?",
  "What is the minimum risk amount?",
  "How do I turn sound off?",
  "How do I install the app?",
];

const SUPPORT_TOPICS: SupportTopic[] = [
  {
    id: "welcome",
    title: "Welcome to BINARY AI support",
    keywords: ["hello", "hi ", "hey", "help", "support", "what can you", "start"],
    answer:
      "I'm the BINARY AI support agent — I know the entire terminal inside out. Ask me about connecting brokers, demo/live balances, auto & manual trade modes, timeframes, the confidence gate, risk amounts, sound, trading history, statistics, installing the app, or anything else on this page.",
  },
  {
    id: "brokers",
    title: "Connected brokers",
    keywords: [
      "broker",
      "pocket option",
      "pocketoption",
      "quotex",
      "qxbroker",
      "iq option",
      "iqoption",
      "instaforex",
      "exnova",
      "deriv",
      "headway",
      "connect",
      "switch broker",
    ],
    answer:
      "The terminal connects to 7 binary brokers: Pocket Option, Quotex (qxbroker.io), IQ Option, InstaForex, Exnova, Deriv and Headway (hw.online). Open the broker button in the top bar (the one with the dropdown arrow next to the active broker) and pick any of them — the terminal switches instantly and each broker keeps its own demo/live ledgers. 'Open broker' in your account menu opens that broker's signed-in cabinet in a new tab.",
  },
  {
    id: "balances",
    title: "Real demo & live balances",
    keywords: [
      "balance",
      "demo",
      "live account",
      "ledger",
      "sync",
      "re-anchor",
      "match",
      "stale",
      "fund",
      "deposit",
      "withdraw",
    ],
    answer:
      "Every connected broker shows a real-time demo AND live balance. Binary brokers expose no public balance API, so the terminal keeps the ledger honest three ways: 1) auto-tracking — every trade debits/credits server-side the moment it settles; 2) the Balance Bridge — a per-user token lets any web or mobile client push the true broker balance to the /balance-sync endpoint; 3) press S to re-anchor the active balance to the value in your broker's cabinet. Deposit and Withdraw in the account menu (and on the account strip) open the broker's own funding pages directly.",
  },
  {
    id: "modes",
    title: "Auto and manual trade modes",
    keywords: ["auto mode", "manual mode", "mode", "physical click", "non-physical"],
    answer:
      "The terminal has two execution modes, one trade at a time. AUTO mode executes non-physically — the machine calls the same execution path directly. MANUAL mode executes through automated physical clicks on the real BUY/SELL buttons. Switch modes in the Trade Execution panel; Start/Stop engages either one. There is no martingale — risk is always fixed at your configured amount, never doubled after a loss.",
  },
  {
    id: "timeframes",
    title: "Trade timeframes",
    keywords: ["timeframe", "expiry", "10s", "30s", "1m", "3m", "5m", "10m", "seconds", "minutes"],
    answer:
      "The machine trades one pair — Gold OTC — across six timeframes: 10s, 30s, 1m, 3m, 5m and 10m. Each timeframe has its own confidence gate memory per broker, and the payout scales with the expiry you pick. Change the expiry from the Trade Execution panel (or the chart card).",
  },
  {
    id: "confidence-gate",
    title: "Confidence Consensus Guide (standby)",
    keywords: [
      "confidence",
      "consensus",
      "gate",
      "threshold",
      "standby",
      "hold",
      "90",
      "win rate",
      "prediction",
    ],
    answer:
      "The Confidence Consensus Guide is the execution gate: the 10-agent neural ensemble must clear it before the machine risks a trade — by default ≥90%. When consensus is below the gate the machine stays on standby and holds, and when a setup looks likely to fail (payout guard, dissent cap or volatility spike) it holds too instead of trading. You can set the gate per broker × timeframe (70% to 90%) from the guide buttons on the terminal, and it applies to BOTH auto and manual modes.",
  },
  {
    id: "risk",
    title: "Risk amount",
    keywords: ["risk", "amount", "stake", "usd", "dollar", "minimum", "1 usd", "$1", "money management"],
    answer:
      "The minimum risk amount per trade is $1, and you can raise it to any higher value from the Trade Execution panel. The machine never risks more than your configured amount, and in volatile markets it actually shrinks the stake (adaptive risk) — never increases it. There is no martingale: after a loss the next trade risks the same fixed amount.",
  },
  {
    id: "sound",
    title: "Sound & alerts",
    keywords: ["sound", "mute", "alerts", "volume", "notification", "chime", "beep"],
    answer:
      "Sound & alerts are one global switch: 'Sound on' / 'Sound off' in your account menu (the circle button at the top right). It controls every chime — win, loss and guard alerts — and it's remembered across sessions. When muted, results still show as toasts and the signal log.",
  },
  {
    id: "history",
    title: "Trading history",
    keywords: ["history", "past trades", "record", "trade log", "closed trades", "results"],
    answer:
      "Every trade the machine places is recorded server-side. Open your account menu → 'Trading history' for the full table (time, pair, direction, mode, risk, expiry, AI confidence, payout, result), filterable by All / Auto / Manual. The dashboard also shows the same table below the stats row.",
  },
  {
    id: "statistics",
    title: "Statistics",
    keywords: ["statistics", "stats", "analytics", "win rate", "pnl", "profit", "loss", "drawdown", "streak"],
    answer:
      "'Statistics' in your account menu opens the Analytics page: total trades, win rate, net P/L, streaks, max drawdown, dissent holds, session P&L per broker, the route audit and the full analytics charts. The dashboard also shows a live stats row with the equity sparkline.",
  },
  {
    id: "install",
    title: "Install the app",
    keywords: ["install", "app", "mobile", "download", "pwa", "home screen", "phone"],
    answer:
      "'Install the app' in your account menu installs BINARY AI as a standalone app (PWA) so it works like a native mobile app — with real-time balances and trade updates. If your browser doesn't offer the one-tap install here, use the browser menu → 'Install app' / 'Add to Home Screen' on any phone or desktop.",
  },
  {
    id: "account-menu",
    title: "Account menu",
    keywords: ["account menu", "sign out", "signout", "logout", "email", "profile", "circle"],
    answer:
      "The circle button at the extreme top right is your account menu — it shows your registered email address and every shortcut: AI settings, Deposit, Withdraw, Open broker, Trading history, Statistics, Sound on/off, Install the app, Support, and Sign out. Signing out returns you to the auth page; the same registered email signs you back in.",
  },
  {
    id: "bridge",
    title: "Balance Bridge pairing",
    keywords: ["bridge", "token", "pair", "pairing", "qr", "endpoint", "mobile app sync", "companion"],
    answer:
      "The Auto-Sync Balance Bridge is how real demo/live balances stay in lock-step with your broker without any API: generate a per-user token (Account strip → Balance Bridge), then any web or mobile client POSTs the true broker balance to the /balance-sync endpoint with that token. Rotate the token anytime to kill old devices. It's the same ledger the machine trades on, so every open terminal re-renders the moment a push lands.",
  },
  {
    id: "trade-through",
    title: "Trade-through & reminders",
    keywords: ["trade through", "trade-through", "route", "ticket", "cabinet", "reminder", "confirm", "routed"],
    answer:
      "Because binary brokers expose no trading API, every execution is handed to the selected broker's cabinet as an exact order ticket (Trade-through panel): pair, direction, amount, expiry and payout. Mark it 'confirmed' when the cabinet fills it. If a ticket sits unconfirmed, the system emails a reminder after your configured delay (per broker, set in the panel) and logs every nudge in the route audit on Analytics.",
  },
  {
    id: "session-limits",
    title: "Daily target & stop",
    keywords: ["daily target", "daily stop", "session", "limit", "pause", "reset today", "budget", "order limit"],
    answer:
      "You can set a daily target and a daily stop for today's session P&L — when either is reached the bot pauses automatically and you can 'Reset today' to start a fresh session. There's also a daily order budget (how many trades the machine may place per day) set in Trade Execution.",
  },
  {
    id: "live-brain",
    title: "Live brain & the agent ensemble",
    keywords: ["live brain", "agent", "ai", "neural", "ensemble", "claude", "deepseek", "chatgpt", "codex", "vly", "cursor", "devin", "gemini", "model", "gateway"],
    answer:
      "The 10-Agent Neural Consensus is an ensemble of AI models (Claude, DeepSeek, ChatGPT, Codex, Vly, Cursor, Devin, Gemini, Grok, Llama) that each read the same Gold OTC window and vote BUY/SELL/HOLD with a confidence score. Toggle the Live brain on the consensus card to swap the local heuristics for real model votes through the configured AI gateway (auto / Vly / OpenRouter). The machine only trades when the ensemble clears the gate.",
  },
];

/** Lowercased keyword containment — pure, no regex surprises. */
function scoreTopic(input: string, topic: SupportTopic): number {
  let hits = 0;
  for (const kw of topic.keywords) {
    if (input.includes(kw)) hits += 1;
  }
  return hits;
}

/** Answer a support question from the knowledge base. Pure + deterministic. */
export function answerSupportQuery(rawInput: string): SupportAnswer {
  const input = ` ${rawInput.trim().toLowerCase()} `;
  if (!input.trim()) {
    return {
      topicId: null,
      title: "BINARY AI support",
      answer:
        "Type a question about the terminal — brokers, balances, trade modes, timeframes, the confidence gate, risk, sound, history, statistics, install — and I'll walk you through it.",
      matched: false,
    };
  }
  let best: SupportTopic | null = null;
  let bestScore = 0;
  for (const topic of SUPPORT_TOPICS) {
    const s = scoreTopic(input, topic);
    if (s > bestScore) {
      best = topic;
      bestScore = s;
    }
  }
  if (best && bestScore > 0) {
    return {
      topicId: best.id,
      title: best.title,
      answer: best.answer,
      matched: true,
    };
  }
  return {
    topicId: null,
    title: "BINARY AI support",
    answer:
      "I didn't find that in my training on the app. Here's what I can help with: connecting any of the 7 brokers (Pocket Option, Quotex, IQ Option, InstaForex, Exnova, Deriv, Headway), real demo/live balances and the Balance Bridge, auto & manual modes, timeframes on Gold OTC, the ≥90% confidence gate and standby, the $1 minimum risk, sound, trading history, statistics, installing the app — or open your account menu and try 'Support' with more detail.",
    matched: false,
  };
}
