# BINARY AI · desktop launcher (Windows) — GitHub edition
#
# This file is safe to publish: it contains NO password and NO deployment URL.
# Right-click -> "Run with PowerShell" (or:
#   powershell -ExecutionPolicy Bypass -File desktop/windows.ps1)
#
# It asks for the activation service URL (unless BINARY_AI_SITE_URL is set)
# and the activation password from your operator, posts { os, password } to
# <siteUrl>/activate, and on success opens the app at the app URL (ask, or
# BINARY_AI_APP_URL if set). After activation the app runs exactly like the
# browser version, step by step: Landing page -> Sign-in -> Terminal.
$ErrorActionPreference = "Stop"

$Os = "windows"

Write-Host "BINARY AI · desktop launcher (Windows)"
Write-Host "--------------------------------------"

if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) {
  Write-Host "curl.exe is required (Windows 10 1803+) — update Windows and try again." -ForegroundColor Red
  exit 1
}

# 1) Activation service URL — env override or prompt.
$SiteUrl = if ($env:BINARY_AI_SITE_URL) { $env:BINARY_AI_SITE_URL } else { Read-Host "Activation service URL (ask your operator)" }
if ([string]::IsNullOrWhiteSpace($SiteUrl)) {
  Write-Host "No URL entered — nothing to activate." -ForegroundColor Red
  exit 1
}

# 2) App URL to open after activation — env override or prompt.
$AppUrl = if ($env:BINARY_AI_APP_URL) { $env:BINARY_AI_APP_URL } else { Read-Host "App URL to open after activation (leave empty to reuse the site host)" }
if ([string]::IsNullOrWhiteSpace($AppUrl)) {
  # Same host as the site URL, root path — a reasonable default for most
  # deployments where the site and the SPA share a Convex deployment.
  $AppUrl = ($SiteUrl -replace '\.convex\.site.*$', '')
}

# 3) Activation password — read WITHOUT echoing.
$sec = Read-Host "Activation password (from your operator)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
if ([string]::IsNullOrWhiteSpace($Password)) {
  Write-Host "No password entered — nothing to activate." -ForegroundColor Red
  exit 1
}

# 4) Activate.
$body = @{ os = $Os; password = $Password } | ConvertTo-Json -Compress
$resp = & curl.exe -sS -m 25 -X POST "$SiteUrl/activate" -H "Content-Type: application/json" -d $body
if ($LASTEXITCODE -ne 0) {
  Write-Host "Could not reach the activation service ($SiteUrl)." -ForegroundColor Red
  exit 1
}
if (-not ($resp -match '"ok"\s*:\s*true')) {
  Write-Host "Activation failed — the operator's key did not match this platform." -ForegroundColor Red
  Write-Host $resp
  exit 1
}

# 5) One-time deep-link token minted by the backend on every successful
#    activation — it takes the app straight into the browser flow below.
$OpenUrl = $AppUrl
try {
  $respObj = $resp | ConvertFrom-Json
  $token = [string]$respObj.launcherToken
  if (-not [string]::IsNullOrWhiteSpace($token)) {
    $sep = if ($AppUrl.Contains("?")) { "&" } else { "?" }
    $OpenUrl = "$AppUrl$sep`launcher=$token"
  }
} catch {
  # token missing/odd response — open the plain app URL, still fine
}

Write-Host ""
Write-Host "Activated — opening the BINARY AI app"
Write-Host "It runs exactly like the browser version, step by step:"
Write-Host "  1. Landing page"
Write-Host "  2. Sign-in"
Write-Host "  3. Terminal"

Start-Process $OpenUrl
exit 0
