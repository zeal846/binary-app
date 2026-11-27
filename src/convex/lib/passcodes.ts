import { RandomReader, generateRandomString } from "@oslojs/crypto/random";

/**
 * Shared subscriber pass-code helpers — no Convex function exports, so this
 * module never enters the generated api graph and cannot create circular
 * type dependencies between the public subscription mutations and the
 * internal send-flow mutation that both use it.
 */

export const EMAIL_RULES = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The only subject lines the subscribe popup may submit. */
export const SUBJECT_OPTIONS = [
  "Request a passcode",
  "Send a passcode",
  "Other issues",
] as const;
export type SubscriptionSubject = (typeof SUBJECT_OPTIONS)[number];

/**
 * Pass codes are only valid for 72 hours from the moment they are issued
 * (initial subscription or operator regeneration). After that window the
 * subscriber must get a fresh code from the terminal operator.
 */
export const PASS_CODE_TTL_MS = 72 * 60 * 60 * 1000;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const enc = new TextEncoder();
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Constant-time hex comparison — no early exit on a mismatching byte. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** ArrayBuffer → base64 (for email attachments from Convex storage). */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** When the subscriber's current pass code stops working (legacy-safe). */
export function expiresAtOf(sub: {
  expiresAt?: number;
  codeUpdatedAt: number;
}): number {
  return sub.expiresAt ?? sub.codeUpdatedAt + PASS_CODE_TTL_MS;
}

/** When the pass code was first used to unlock the landing page (or null). */
export function usedAtOf(sub: { usedAt?: number }): number | null {
  return sub.usedAt ?? null;
}

/**
 * True once the pass code has been USED to unlock the landing page. A used
 * code has become "active" — the same email can never be used to generate
 * another unique pass code again (regeneration is permanently blocked).
 */
export function isUsed(sub: { usedAt?: number }): boolean {
  return sub.usedAt != null;
}

/** True once the 72-hour validity window has elapsed. */
export function isExpired(
  sub: { expiresAt?: number; codeUpdatedAt: number },
  now = Date.now(),
): boolean {
  return now > expiresAtOf(sub);
}

/** Random 6-digit numeric pass code (same generator as the OTP channel). */
export function generatePassCode(): string {
  const random: RandomReader = {
    read(bytes: Uint8Array) {
      crypto.getRandomValues(bytes);
    },
  };
  return generateRandomString(random, "0123456789", 6);
}

/** sha-256 hex digest — how subscriber pass codes are stored (never plain). */
export async function hashPassCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(code));
  return toHex(new Uint8Array(digest));
}
