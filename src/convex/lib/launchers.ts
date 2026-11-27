/**
 * Pure builders for the desktop launcher scripts.
 *
 * Each request generates ONE self-contained launcher for the requested OS
 * with the REAL app URL (the SPA the launcher opens) and site URL (the
 * Convex site the launcher activates against) baked in as defaults — both
 * overridable with BINARY_AI_APP_URL / BINARY_AI_SITE_URL. The launcher:
 *   1. prompts for the activation password WITHOUT echoing it,
 *   2. POSTs { os, password } to <siteUrl>/activate,
 *   3. on success opens the app at `appUrl?launcher=<token>` — the one-time
 *      deep-link token the backend mints on every activation, which lets the
 *      app step straight into the same flow as the browser version:
 *      Landing page → Sign-in → Terminal,
 *   4. on failure prints the server's real error and exits non-zero.
 *
 * The activation password is NEVER embedded here — it travels only through
 * the operator's email and the encrypted backend record.
 */

import type { DownloadOs } from "./downloadPass";

export interface LauncherFile {
  filename: string;
  contentType: string;
  content: string;
}

/** Validate an http(s) URL for baking into a launcher (defense in depth). */
export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const BASH_LAUNCHER = (os: DownloadOs, appUrl: string, siteUrl: string) => `#!/usr/bin/env bash
# BINARY AI · desktop launcher (${os}) — generated per download
set -euo pipefail

APP_URL="\${BINARY_AI_APP_URL:-${appUrl}}"
SITE_URL="\${BINARY_AI_SITE_URL:-${siteUrl}}"
OS="${os}"

echo "BINARY AI · desktop launcher (${os})"
echo "App: $APP_URL"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required — install it and run this launcher again." >&2
  exit 1
fi

read -rsp "Activation password (from your operator): " PASSWORD
echo

if [ -z "$PASSWORD" ]; then
  echo "No password entered — nothing to activate." >&2
  exit 1
fi

RESP="$(curl -sS -m 25 -X POST "$SITE_URL/activate" \\
  -H 'Content-Type: application/json' \\
  -d "{\\"os\\":\\"$OS\\",\\"password\\":\\"$PASSWORD\\"}")"

if ! printf '%s' "$RESP" | grep -q '"ok"[[:space:]]*:[[:space:]]*true'; then
  echo "Activation failed — the operator's key did not match this platform." >&2
  printf '%s\\n' "$RESP" >&2
  exit 1
fi

# One-time deep-link token minted by the backend on every successful
# activation — it takes the app straight into the browser flow below.
TOKEN="$(printf '%s' "$RESP" | sed -n 's/.*"launcherToken"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')"
if [ -n "$TOKEN" ]; then
  case "$APP_URL" in
    *\\?*) OPEN_URL="\${APP_URL}&launcher=\${TOKEN}" ;;
    *)     OPEN_URL="\${APP_URL}?launcher=\${TOKEN}" ;;
  esac
else
  OPEN_URL="$APP_URL"
fi

echo "Activated — opening the BINARY AI app"
echo "It runs exactly like the browser version, step by step:"
echo "  1. Landing page"
echo "  2. Sign-in"
echo "  3. Terminal"

if [ "${os}" = "macos" ]; then
  open "$OPEN_URL" >/dev/null 2>&1 || true
else
  xdg-open "$OPEN_URL" >/dev/null 2>&1 || open "$OPEN_URL" >/dev/null 2>&1 || true
fi
exit 0
`;

const POWERSHELL_LAUNCHER = (
  os: DownloadOs,
  appUrl: string,
  siteUrl: string,
) => `# BINARY AI · desktop launcher (${os}) — generated per download
# Windows: right-click -> "Run with PowerShell" (or: powershell -File binary-ai.ps1)
$ErrorActionPreference = "Stop"

$AppUrl = if ($env:BINARY_AI_APP_URL) { $env:BINARY_AI_APP_URL } else { "${appUrl}" }
$SiteUrl = if ($env:BINARY_AI_SITE_URL) { $env:BINARY_AI_SITE_URL } else { "${siteUrl}" }
$Os = "${os}"

Write-Host "BINARY AI · desktop launcher (${os})"
Write-Host "App: $AppUrl"

if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) {
  Write-Host "curl.exe is required (Windows 10 1803+) — update Windows and try again." -ForegroundColor Red
  exit 1
}

$sec = Read-Host "Activation password (from your operator)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
if ([string]::IsNullOrWhiteSpace($Password)) {
  Write-Host "No password entered — nothing to activate." -ForegroundColor Red
  exit 1
}

$body = @{ os = $Os; password = $Password } | ConvertTo-Json -Compress
$resp = & curl.exe -sS -m 25 -X POST "$SiteUrl/activate" -H "Content-Type: application/json" -d $body
if ($LASTEXITCODE -ne 0) {
  Write-Host "Could not reach the activation service ($SiteUrl)." -ForegroundColor Red
  exit 1
}
if (-not ($resp -match '"ok"\\s*:\\s*true')) {
  Write-Host "Activation failed — the operator's key did not match this platform." -ForegroundColor Red
  Write-Host $resp
  exit 1
}

# One-time deep-link token minted by the backend on every successful
# activation — it takes the app straight into the browser flow below.
$OpenUrl = $AppUrl
try {
  $respObj = $resp | ConvertFrom-Json
  $token = [string]$respObj.launcherToken
  if (-not [string]::IsNullOrWhiteSpace($token)) {
    $sep = if ($AppUrl.Contains("?")) { "&" } else { "?" }
    $OpenUrl = "$AppUrl$sep\`launcher=$token"
  }
} catch {
  # token missing/odd response — open the plain app URL, still fine
}

Write-Host "Activated — opening the BINARY AI app"
Write-Host "It runs exactly like the browser version, step by step:"
Write-Host "  1. Landing page"
Write-Host "  2. Sign-in"
Write-Host "  3. Terminal"

Start-Process $OpenUrl
exit 0
`;

const FILENAMES: Record<DownloadOs, string> = {
  linux: "binary-ai.sh",
  macos: "binary-ai.command",
  windows: "binary-ai.ps1",
};

/**
 * NO-PASSWORD launcher (bash/macOS) — used by the terminal operator's own
 * desktop-apps window (any email, or Continue as guest). There is no
 * activation password to enter: the launcher opens the app directly and the
 * app runs exactly like the browser version, step by step: Landing page →
 * Sign-in → Terminal.
 */
const BASH_GUEST_LAUNCHER = (os: DownloadOs, appUrl: string) => `#!/usr/bin/env bash
# BINARY AI · desktop launcher (${os}) — operator / guest edition, NO activation password
set -euo pipefail

APP_URL="\${BINARY_AI_APP_URL:-${appUrl}}"

echo "BINARY AI · desktop launcher (${os})"
echo "App: $APP_URL"
echo
if ! command -v curl >/dev/null 2>&1; then
  echo "curl is recommended for this launcher." >&2
fi

echo "No activation password needed — opening the BINARY AI app."
echo "It runs exactly like the browser version, step by step:"
echo "  1. Landing page"
echo "  2. Sign-in"
echo "  3. Terminal"

if [ "${os}" = "macos" ]; then
  open "$APP_URL" >/dev/null 2>&1 || true
else
  xdg-open "$APP_URL" >/dev/null 2>&1 || open "$APP_URL" >/dev/null 2>&1 || true
fi
exit 0
`;

/**
 * NO-PASSWORD launcher (Windows / PowerShell) — operator / guest edition.
 */
const POWERSHELL_GUEST_LAUNCHER = (os: DownloadOs, appUrl: string) => `# BINARY AI · desktop launcher (${os}) — operator / guest edition, NO activation password
# Windows: right-click -> "Run with PowerShell" (or: powershell -File binary-ai.ps1)
$ErrorActionPreference = "Stop"

$AppUrl = if ($env:BINARY_AI_APP_URL) { $env:BINARY_AI_APP_URL } else { "${appUrl}" }

Write-Host "BINARY AI · desktop launcher (${os})"
Write-Host "App: $AppUrl"
Write-Host "No activation password needed — opening the BINARY AI app."
Write-Host "It runs exactly like the browser version, step by step:"
Write-Host "  1. Landing page"
Write-Host "  2. Sign-in"
Write-Host "  3. Terminal"

Start-Process $AppUrl
exit 0
`;

/**
 * Build the launcher file for an OS with the real URLs baked in. Throws on a
 * non-http(s) URL so a malformed client-supplied origin can never reach the
 * storage writer.
 *
 * `guest: true` builds the NO-PASSWORD operator/guest edition — the launcher
 * opens the app URL directly instead of prompting for an activation password
 * (the terminal operator's own desktop apps don't need one). The subscriber
 * edition (default) keeps the activation-password flow.
 */
export function buildLauncher(
  os: DownloadOs,
  appUrl: string,
  siteUrl: string,
  opts?: { guest?: boolean },
): LauncherFile {
  if (!isValidHttpUrl(appUrl)) throw new Error("Invalid app URL.");
  if (!isValidHttpUrl(siteUrl)) throw new Error("Invalid site URL.");
  const content = opts?.guest
    ? os === "windows"
      ? POWERSHELL_GUEST_LAUNCHER(os, appUrl)
      : BASH_GUEST_LAUNCHER(os, appUrl)
    : os === "windows"
      ? POWERSHELL_LAUNCHER(os, appUrl, siteUrl)
      : BASH_LAUNCHER(os, appUrl, siteUrl);
  return {
    filename: FILENAMES[os],
    contentType: os === "windows" ? "text/plain" : "application/x-sh",
    content,
  };
}
