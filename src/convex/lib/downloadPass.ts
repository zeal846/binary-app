/**
 * Pure, framework-free helpers for the desktop-download activation system.
 *
 * Every request generates a DIFFERENT random activation password. The
 * password is only ever stored AES-256-GCM encrypted (see lib/crypto.ts) and
 * is delivered to the TERMINAL OPERATOR by email — never returned to the
 * downloader and never embedded in any download artifact. The launcher the
 * downloader runs prompts for the password once and activates against
 * POST /activate. Nothing here is mocked: generation is cryptographically
 * random, matching is constant-time.
 *
 * Password lifecycle: every NEW password (issue / update / change / unblock
 * of an unused key) is valid for exactly 72 hours. If it is never used to
 * activate the desktop app within that window it is tagged EXPIRED and can
 * no longer activate; once used even once it becomes ACTIVE and stays
 * re-usable for re-runs of the app.
 */

export type DownloadOs = "linux" | "macos" | "windows";

/** A fresh activation password must be used within 72 hours or it expires. */
export const DOWNLOAD_PASSWORD_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours

/** Launcher deep-link tokens are single-use and short-lived. */
export const LAUNCHER_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

export const DOWNLOAD_OS: readonly DownloadOs[] = [
  "linux",
  "macos",
  "windows",
];

export const DOWNLOAD_OS_LABEL: Record<DownloadOs, string> = {
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
};

/** True when the value is one of the supported desktop operating systems. */
export function isOs(value: unknown): value is DownloadOs {
  return value === "linux" || value === "macos" || value === "windows";
}

/**
 * Unambiguous alphabet — no 0/O/1/l/I — so a hand-typed activation password
 * can never be confused between characters. 57 symbols × 20 chars ≈ 117 bits
 * of entropy; the modulo bias is negligible at this size.
 */
const PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"; // gitleaks:allow — public alphabet

/** Generate a fresh random activation password (cryptographically secure). */
export function generatePassword(length = 20): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
  }
  return out;
}

/** Constant-time string comparison — no early exit on a mismatching char. */
export function passwordsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Cryptographically random 32-hex-char launcher token (16 bytes) — minted on
 * every successful activation and handed to the launcher so it can deep-link
 * the app straight into the landing page → auth → terminal flow.
 */
export function generateLauncherToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * sha-256 hex — used to store launcher tokens WITHOUT ever keeping plaintext.
 * Web Crypto (`crypto.subtle`), same runtime-safe primitive the AES helpers
 * in lib/crypto.ts already use, so it works in mutations AND actions.
 */
export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Loose e-mail shape check used by the optional requester field. */
export function isPlausibleEmail(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

/**
 * Random 6-digit numeric code (cryptographically secure) — the same shape the
 * operator-passcode / email-reveal flows use, so the change-code email is
 * indistinguishable from the rest of the app's secure codes.
 */
export function generateNumericCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += String(bytes[i] % 10);
  }
  return out;
}

/**
 * Validate an operator-chosen activation password for the 10-second change
 * window: 8–64 printable characters, no surrounding whitespace. The generated
 * keys use the unambiguous alphabet; an operator-typed key just needs to be
 * strong enough to type into a launcher once.
 */
export function isValidEditablePassword(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const pw = value.trim();
  if (pw.length < 8 || pw.length > 64) return false;
  return /^[^\s]{8,64}$/.test(pw);
}

/**
 * The full activation-password email body (ASCII report style, the same
 * format as the original download request) — shared by the request, re-send,
 * update and change flows so the operator always sees the same layout
 * regardless of which button produced the delivery.
 */
export function activationPasswordEmail(opts: {
  os: DownloadOs;
  downloadId: string;
  password: string;
  reason: "new" | "resent" | "updated" | "changed";
}): string {
  const reasonLine =
    opts.reason === "new"
      ? "New activation password"
      : opts.reason === "resent"
        ? "Activation password (re-sent)"
        : opts.reason === "updated"
          ? "NEW activation password (updated)"
          : "CHANGED activation password";
  return [
    "╔══════════════════════════════════════════════════════╗",
    "║   BINARY AI DESKTOP DOWNLOAD — ACTIVATION PASSWORD   ║",
    "╠══════════════════════════════════════════════════════╣",
    `║ ${reasonLine}`.padEnd(55) + " ║",
    `║ Operating system  : ${opts.os.toUpperCase()}`.padEnd(55) + " ║",
    `║ Download ID       : ${opts.downloadId}`.padEnd(55) + " ║",
    "╠══════════════════════════════════════════════════════╣",
    `║ ACTIVATION PASSWORD: ${opts.password}`.padEnd(55) + " ║",
    "╠══════════════════════════════════════════════════════╣",
    "║ Send this password to the downloader — the launcher    ║",
    "║ asks for it once before opening the app. It is stored   ║",
    "║ encrypted in the backend and can be revealed from the   ║",
    "║ operator console if this email is ever lost.            ║",
    "╠══════════════════════════════════════════════════════╣",
    "║ EXPIRY: this password auto-expires 72 hours after      ║",
    "║ issue if it is never used to activate. Once used even  ║",
    "║ once it stays ACTIVE and re-usable for re-runs.        ║",
    "╚══════════════════════════════════════════════════════╝",
    "",
    "After activation, the desktop app runs exactly like the browser",
    "version, step by step: Landing page → Sign-in → Terminal.",
  ].join("\n");
}
