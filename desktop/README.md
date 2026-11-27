# BINARY AI · Desktop launchers (GitHub edition)

These files are the generic, commit-safe launchers for Linux, macOS and
Windows. They are **safe to publish**: they contain no passwords and no
deployment URLs.

- `linux.sh` — run with `bash desktop/linux.sh`
- `macos.command` — double-click (or `chmod +x macos.command && ./macos.command`)
- `windows.ps1` — the Windows desktop app runs in **PowerShell**:
  - double-click `run-windows.bat` (launches `windows.ps1` with
    `-ExecutionPolicy Bypass`, so it runs on any machine), or
  - right-click `windows.ps1` → “Run with PowerShell”, or
  - `powershell -ExecutionPolicy Bypass -File desktop/windows.ps1`

Each launcher asks for the activation service URL (unless `BINARY_AI_SITE_URL`
is set) and the activation password from your operator, posts
`{ os, password }` to `<siteUrl>/activate`, and on success opens the app.

## Who can get a desktop app — subscribers only

The backend recognizes **exactly one email** for the desktop-download
lifecycle (generating / blocking / unblocking / deleting / changing /
updating / sending an activation password): the subscriber email stored in
the backend from the access-gate subscribe flow. Requesting a launcher for
any other email is refused server-side — a desktop app is a subscriber perk.
When you request a download on the web app’s `/download` page, enter the same
email you subscribed with.

## How activation works

1. **A download is requested** (on the web app’s `/download` page, or by the
   operator from the terminal console). The backend checks the requester
   email against the registered subscribers, generates a **unique random
   activation password** for that request, stores it **AES-256-GCM
   encrypted** (never plaintext, never in this repo), and emails it
   **automatically to the terminal operator**.
2. The operator hands that password to the downloader (and the activation
   service URL if it isn’t already known).
3. The launcher asks for the URL and the password, posts
   `{ os, password }` to `<siteUrl>/activate`, and on success opens the app.

The same key keeps working if the launcher is re-run (re-installs), and the
operator can always reveal it again from the terminal console if an email is
ever lost. A password that is never used within **72 hours auto-expires**;
once used even once it stays **active for re-runs**.

## Environment overrides

- `BINARY_AI_SITE_URL` — the activation service URL (skips the prompt)
- `BINARY_AI_APP_URL` — the app URL to open after activation (skips the prompt)

## Web-generated launchers

When a visitor downloads from the app’s `/download` page, the backend
generates a *per-request* launcher with the real deployment URLs already baked
in and a fresh password emailed to the operator — the same `/activate`
contract these files use. You can also drive the terminal from the CLI:

```bash
node cli/binary-ai.mjs status --site <siteUrl> --token <bridgeToken>
node cli/binary-ai.mjs activate --site <siteUrl> --os linux --password <pw>
```

See `../cli/README.md` for the full CLI reference.
