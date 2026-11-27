#!/usr/bin/env node
/**
 * BINARY AI CLI — zero dependencies (Node 18+, global fetch).
 *
 * Talks to the SAME HTTP routes the browser overlay and desktop launchers
 * use, so every value printed is real backend state — no mock, no simulation:
 *
 *   # Activate a desktop launcher (same endpoint the generated launchers call)
 *   node cli/binary-ai.mjs activate --site <siteUrl> --os linux --password <pw>
 *
 *   # Live snapshot: per-broker balances, signal, open trade, tickets, settings
 *   node cli/binary-ai.mjs status --site <siteUrl> --token <bridgeToken> [--broker <id>]
 *
 *   # Latest AI consensus signal + every agent's vote
 *   node cli/binary-ai.mjs signals --site <siteUrl> --token <bridgeToken> [--broker <id>]
 *
 *   # Recent routed broker tickets with confirmation state
 *   node cli/binary-ai.mjs trades --site <siteUrl> --token <bridgeToken> [--broker <id>]
 *
 * `--token` is your per-user Balance Bridge token (terminal → Balance Bridge
 * panel). It authenticates GET /overlay-state exactly like the broker-side
 * Violentmonkey overlay userscript.
 */

const OS_VALUES = ["linux", "macos", "windows"];
const BROKERS = [
  "pocketoption",
  "quotex",
  "iqoption",
  "instaforex",
  "exnova",
  "deriv",
  "headway",
];

// ---------------------------------------------------------------------------
// CLI arg parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(arg);
    }
  }
  return args;
}

const USAGE = `BINARY AI CLI — real backend state over the same HTTP routes the overlay uses.

Usage:
  node cli/binary-ai.mjs activate --site <siteUrl> --os <os> --password <pw>
  node cli/binary-ai.mjs status   --site <siteUrl> --token <bridgeToken> [--broker <id>]
  node cli/binary-ai.mjs signals  --site <siteUrl> --token <bridgeToken> [--broker <id>]
  node cli/binary-ai.mjs trades   --site <siteUrl> --token <bridgeToken> [--broker <id>]

Options:
  --site     Convex site URL, e.g. https://proper-sheep-175.convex.site
  --token    Your per-user Balance Bridge token (terminal → Balance Bridge panel)
  --os       linux | macos | windows
  --password The activation password issued to your operator
  --broker   Optional narrowing: ${BROKERS.join(" | ")}
  --json     Print raw JSON instead of the formatted table
  --help     Show this help
`;

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function normalizeSite(site) {
  const s = String(site ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(s)) {
    throw new Error("--site must be a full http(s) URL, e.g. https://proper-sheep-175.convex.site");
  }
  return s;
}

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

function fmtMoney(n) {
  return (typeof n === "number" ? n : 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtTs(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function pad(value, width) {
  const s = String(value);
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function printLine() {
  console.log("-".repeat(78));
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Activate a desktop launcher against POST /activate. */
async function cmdActivate(args) {
  const site = normalizeSite(args.site);
  const os = String(args.os ?? "").trim().toLowerCase();
  if (!OS_VALUES.includes(os)) {
    throw new Error(`--os must be one of: ${OS_VALUES.join(", ")}`);
  }
  const password = String(args.password ?? "").trim();
  if (password.length < 8) {
    throw new Error("--password must be the activation password issued to your operator (min 8 chars).");
  }
  const { status, data } = await postJson(`${site}/activate`, { os, password });
  if (status !== 200 || data?.ok !== true) {
    throw new Error(`Activation failed (HTTP ${status}): ${data?.error ?? "unknown error"}`);
  }
  console.log("BINARY AI · desktop activation");
  printLine();
  console.log(`  OS          : ${os}`);
  console.log(`  Activated   : ${data.activated ? "yes" : "no"}`);
  console.log(`  Re-run      : ${data.already ? "yes (key was already active — re-use works)" : "no (first activation)"}`);
  console.log(`  Download ID : ${data.downloadId ?? "—"}`);
  console.log(`  Deep link   : ${data.launcherToken ? `app opened with one-time token (15 min, single use)` : "none"}`);
  printLine();
  console.log("The app now runs exactly like the browser version, step by step:");
  console.log("  1. Landing page");
  console.log("  2. Sign-in");
  console.log("  3. Terminal");
}

/** Live snapshot: balances, signal, open trade, settings, pending commands. */
async function cmdStatus(args) {
  const site = normalizeSite(args.site);
  const token = String(args.token ?? "").trim();
  if (token.length < 8) {
    throw new Error("--token is required (your Balance Bridge token from the terminal).");
  }
  const url = `${site}/overlay-state?token=${encodeURIComponent(token)}${args.broker ? `&broker=${encodeURIComponent(args.broker)}` : ""}`;
  const { status, data } = await getJson(url);
  if (status !== 200 || data?.ok !== true) {
    throw new Error(`Status failed (HTTP ${status}): ${data?.error ?? "unknown error"}`);
  }

  console.log("BINARY AI · terminal status (real backend state)");
  printLine();

  // Balances — the real demo/live ledger rows per connected broker.
  const accounts = data.accounts ?? [];
  if (accounts.length === 0) {
    console.log("  Balances     : none synced yet — connect a broker + match its balance first.");
  } else {
    console.log("  Balances (per broker, demo/live):");
    for (const a of accounts) {
      const tag = a.connected ? "" : " (not connected)";
      console.log(
        `    ${pad(a.brokerLabel ?? a.broker, 14)} ${pad((a.accountType ?? "").toUpperCase(), 5)} $${fmtMoney(a.balance)}${tag} · synced ${a.syncedFrom ?? "?"} ${fmtTs(a.syncedAt)}`,
      );
    }
  }

  // Latest AI consensus signal.
  const sig = data.signal;
  if (sig) {
    console.log(`  Signal       : ${sig.direction} @ ${sig.consensus}% consensus (${fmtTs(sig.at)})`);
  } else {
    console.log("  Signal       : none yet");
  }

  // Current open trade.
  const trade = data.openTrade;
  if (trade) {
    console.log(`  Open trade   : ${trade.direction} ${trade.pair} · $${fmtMoney(trade.amount)} · ${trade.payoutPct}% payout · conf ${trade.confidence}% · settles ${fmtTs(trade.settleAt)}`);
  } else {
    console.log("  Open trade   : none (machine on standby)");
  }

  // Settings summary.
  const s = data.settings;
  if (s) {
    console.log(`  Settings     : ${s.pair} · ${s.timeframe} · risk $${fmtMoney(s.riskAmount)} · ${s.mode} mode · ${s.running ? "RUNNING" : "stopped"} · feed ${s.feedMode ?? "?"}${s.confidenceGate != null ? ` · gate ≥${s.confidenceGate}%` : ""}`);
  }

  // Pending broker commands — the overlay's work queue.
  const actions = data.pendingActions ?? [];
  if (actions.length > 0) {
    console.log(`  Pending      : ${actions.length} broker command(s) awaiting the overlay:`);
    for (const a of actions) {
      console.log(`    ${a.type} · ${a.mode ?? "?"} · ${a.status}${a.ackedAt ? " · acknowledged" : ""}`);
    }
  } else {
    console.log("  Pending      : none — the broker overlay is idle");
  }
}

/** Latest AI consensus signal + every agent's vote. */
async function cmdSignals(args) {
  const site = normalizeSite(args.site);
  const token = String(args.token ?? "").trim();
  if (token.length < 8) {
    throw new Error("--token is required (your Balance Bridge token from the terminal).");
  }
  const url = `${site}/overlay-state?token=${encodeURIComponent(token)}${args.broker ? `&broker=${encodeURIComponent(args.broker)}` : ""}`;
  const { status, data } = await getJson(url);
  if (status !== 200 || data?.ok !== true) {
    throw new Error(`Signals failed (HTTP ${status}): ${data?.error ?? "unknown error"}`);
  }
  const sig = data.signal;
  if (!sig) {
    console.log("BINARY AI · signals");
    printLine();
    console.log("  No signal generated yet — the agent swarm is still warming up.");
    return;
  }
  console.log("BINARY AI · signals");
  printLine();
  console.log(`  Consensus    : ${sig.direction} @ ${sig.consensus}% (${fmtTs(sig.at)})`);
  console.log(`  Agents (${(sig.agents ?? []).length}):`);
  for (const agent of sig.agents ?? []) {
    console.log(`    ${pad(agent.name, 18)} ${pad(agent.vote ?? "?", 5)} conf ${agent.confidence}%`);
  }
}

/** Recent routed broker tickets with confirmation state. */
async function cmdTrades(args) {
  const site = normalizeSite(args.site);
  const token = String(args.token ?? "").trim();
  if (token.length < 8) {
    throw new Error("--token is required (your Balance Bridge token from the terminal).");
  }
  const url = `${site}/overlay-state?token=${encodeURIComponent(token)}${args.broker ? `&broker=${encodeURIComponent(args.broker)}` : ""}`;
  const { status, data } = await getJson(url);
  if (status !== 200 || data?.ok !== true) {
    throw new Error(`Trades failed (HTTP ${status}): ${data?.error ?? "unknown error"}`);
  }
  const routes = data.routes ?? [];
  console.log("BINARY AI · routed broker tickets (real backend state)");
  printLine();
  if (routes.length === 0) {
    console.log("  No routed tickets yet.");
    return;
  }
  for (const r of routes) {
    const state = r.confirmedAt
      ? `confirmed ${fmtTs(r.confirmedAt)}`
      : "unconfirmed (waiting for the overlay)";
    console.log(
      `  ${pad(r.direction ?? "?", 6)} ${pad(r.pair ?? "?", 10)} $${fmtMoney(r.amount)} · ${r.payoutPct}% payout · ${r.expirySeconds}s · ${r.brokerLabel ?? r.broker} · routed ${fmtTs(r.routedAt)} · ${state}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
// NOTE: `node:url` is imported lazily inside the direct-run guard below (not
// at module top level) purely to keep the module import-side-effect-free for
// unit tests — the CLI still has zero npm dependencies.

/**
 * Run one command. Commands THROW on failure (main prints the error + exits
 * non-zero) so the individual command functions stay unit-testable without
 * killing a test runner — the CLI itself is a thin client over the same HTTP
 * routes the browser overlay and desktop launchers use.
 */
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const command = args._[0];

  if (args.help || command === "help" || command === undefined) {
    console.log(USAGE);
    return command === undefined ? 1 : 0;
  }

  switch (command) {
    case "activate":
      await cmdActivate(args);
      return 0;
    case "status":
      await cmdStatus(args);
      return 0;
    case "signals":
      await cmdSignals(args);
      return 0;
    case "trades":
      await cmdTrades(args);
      return 0;
    default:
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  }
}

// Run only when invoked directly (`node cli/binary-ai.mjs …`), never when
// imported by tests or other modules. `pathToFileURL` normalizes argv[1]
// whether Node handed us a RELATIVE path (e.g. `cli/binary-ai.mjs`) or an
// ABSOLUTE one — it resolves both against the cwd.
if (process.argv[1] !== undefined) {
  try {
    const { pathToFileURL } = await import("node:url");
    const entry = pathToFileURL(process.argv[1]).href;
    if (import.meta.url === entry) {
      main().then(
        (code) => process.exit(code),
        (error) => {
          console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
          process.exit(1);
        },
      );
    }
  } catch {
    // Unresolvable argv[1] — nothing to run; keep the module import-safe.
  }
}

export { parseArgs, fmtMoney, fmtTs, pad, cmdActivate, cmdStatus, cmdSignals, cmdTrades, USAGE };

