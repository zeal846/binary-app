/**
 * Gate-session helpers.
 *
 * The landing page is only reachable AFTER a successful unlock on the Gate
 * page (`/`): the terminal operator (email + passphrase) or a subscriber
 * (email + pass code). Both unlock handlers stamp `binary-ai-gate-unlocked`
 * into sessionStorage; the `RequireGate` route guard bounces any direct hit
 * on `/landing` without that stamp straight back to `/`.
 *
 * sessionStorage (not localStorage) intentionally matches the unlock
 * semantics — the unlock is scoped to the current tab session.
 */
export const GATE_UNLOCKED_KEY = "binary-ai-gate-unlocked";

/** True when this browser session has passed the Gate unlock screen. */
export function isGateUnlocked(): boolean {
  if (typeof sessionStorage === "undefined") return false;
  return sessionStorage.getItem(GATE_UNLOCKED_KEY) === "1";
}

/** Stamp the current session as having unlocked the Gate (operator OR subscriber). */
export function markGateUnlocked(): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(GATE_UNLOCKED_KEY, "1");
}
