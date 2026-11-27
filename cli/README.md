# BINARY AI CLI

Zero-dependency Node CLI (Node 18+, global `fetch`). It talks to the **same
HTTP routes** the browser overlay uses, so every value printed is real backend
state — no mock, no simulation.

```bash
# Activate a desktop launcher (same endpoint the generated launchers call)
node cli/binary-ai.mjs activate --site <siteUrl> --os linux --password <pw>

# Live snapshot: per-broker balances, signal, open trade, tickets, settings
node cli/binary-ai.mjs status --site <siteUrl> --token <bridgeToken> [--broker <id>]

# Latest AI consensus signal + every agent's vote
node cli/binary-ai.mjs signals --site <siteUrl> --token <bridgeToken> [--broker <id>]

# Recent routed broker tickets with confirmation state
node cli/binary-ai.mjs trades --site <siteUrl> --token <bridgeToken> [--broker <id>]
```

- `--site` — the Convex site URL, e.g. `https://proper-sheep-175.convex.site`
- `--token` — your per-user **Balance Bridge token** (terminal → Balance
  Bridge panel). It authenticates `GET /overlay-state` exactly like the
  broker-side overlay userscript.
- `--os` — `linux | macos | windows`
- `--broker` — optional narrowing: `pocketoption | quotex | iqoption |
  instaforex | exnova | deriv | headway`

## What `status` shows

- **Balances** — the real demo/live ledger rows per connected broker, with
  the sync source (`web` / `mobile` / `overlay` / `api`) that last matched
  them to the broker account.
- **Signal** — the latest AI consensus and each of the 10 agents’ votes.
- **Open trade** — the current Gold OTC position and its settlement time.
- **Settings** — pair, timeframe, fixed risk, mode, running state, gate and
  feed mode.
- **Pending broker commands** — the overlay’s work queue.

Everything is read-only and reactive on the backend; the CLI just prints the
snapshot at call time.
