#!/usr/bin/env bash
# BINARY AI · desktop launcher (macOS) — GitHub edition
#
# This file is safe to publish: it contains NO password and NO deployment URL.
# Double-click it (or run `chmod +x macos.command && ./macos.command`).
#
# It asks for the activation service URL (unless BINARY_AI_SITE_URL is set)
# and the activation password from your operator, posts { os, password } to
# <siteUrl>/activate, and on success opens the app at the app URL (ask, or
# BINARY_AI_APP_URL if set). After activation the app runs exactly like the
# browser version, step by step: Landing page → Sign-in → Terminal.
set -euo pipefail

OS="macos"

echo "BINARY AI · desktop launcher (macOS)"
echo "------------------------------------"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required — install Xcode Command Line Tools and try again." >&2
  exit 1
fi

# 1) Activation service URL — env override or prompt.
if [ -n "${BINARY_AI_SITE_URL:-}" ]; then
  SITE_URL="$BINARY_AI_SITE_URL"
else
  read -rp "Activation service URL (ask your operator): " SITE_URL
fi
if [ -z "$SITE_URL" ]; then
  echo "No URL entered — nothing to activate." >&2
  exit 1
fi

# 2) App URL to open after activation — env override or prompt.
if [ -n "${BINARY_AI_APP_URL:-}" ]; then
  APP_URL="$BINARY_AI_APP_URL"
else
  read -rp "App URL to open after activation (leave empty to reuse the site host): " APP_URL
fi
if [ -z "$APP_URL" ]; then
  APP_URL="$(printf '%s' "$SITE_URL" | sed 's#\.[a-z.]*\.convex\.site.*##')"
fi

# 3) Activation password — prompted WITHOUT echoing.
read -rsp "Activation password (from your operator): " PASSWORD
echo
if [ -z "$PASSWORD" ]; then
  echo "No password entered — nothing to activate." >&2
  exit 1
fi

# 4) Activate.
RESP="$(curl -sS -m 25 -X POST "$SITE_URL/activate" \
  -H 'Content-Type: application/json' \
  -d "{\"os\":\"$OS\",\"password\":\"$PASSWORD\"}")"

if ! printf '%s' "$RESP" | grep -q '"ok"[[:space:]]*:[[:space:]]*true'; then
  echo "Activation failed — the operator's key did not match this platform." >&2
  printf '%s\n' "$RESP" >&2
  exit 1
fi

# 5) One-time deep-link token minted by the backend on every successful
#    activation — it takes the app straight into the browser flow below.
TOKEN="$(printf '%s' "$RESP" | sed -n 's/.*"launcherToken"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
if [ -n "$TOKEN" ]; then
  case "$APP_URL" in
    *\?*) OPEN_URL="${APP_URL}&launcher=${TOKEN}" ;;
    *)    OPEN_URL="${APP_URL}?launcher=${TOKEN}" ;;
  esac
else
  OPEN_URL="$APP_URL"
fi

echo
echo "Activated — opening the BINARY AI app"
echo "It runs exactly like the browser version, step by step:"
echo "  1. Landing page"
echo "  2. Sign-in"
echo "  3. Terminal"

open "$OPEN_URL" >/dev/null 2>&1 || true

# Keep the Terminal window open after a double-click so the result is readable.
echo
read -rp "Press Enter to close this window…" _
exit 0
