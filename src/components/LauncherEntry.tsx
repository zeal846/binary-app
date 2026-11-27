import { api } from "@/convex/_generated/api";
import { markGateUnlocked } from "@/lib/gate-session";
import { useMutation } from "convex/react";
import { useEffect } from "react";

/**
 * Desktop-app deep-link entry.
 *
 * After a desktop launcher activates (POST /activate) it opens
 * `appUrl?launcher=<token>` — the one-time token the backend minted on that
 * activation. This component redeems it and, on success, unlocks the gate so
 * the desktop app steps straight into the exact same flow as the browser
 * version, step by step: Landing page → Sign-in → Terminal.
 *
 * Nothing is mocked: the token is validated server-side (sha-256 match,
 * 15-minute window, single use — a used or expired token is refused) and the
 * URL is stripped immediately so a refresh can never re-redeem it.
 */
export function LauncherEntry() {
  const redeem = useMutation(api.launcher.redeemLauncherToken);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("launcher");
    if (!token || token.length < 16) return;

    // Strip the token from the URL right away — a refresh must not re-redeem
    // (the backend consumes the token exactly once anyway).
    params.delete("launcher");
    const query = params.toString();
    const clean = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", clean);

    let cancelled = false;
    void (async () => {
      try {
        const res = await redeem({ token });
        if (cancelled) return;
        if (res.ok) {
          markGateUnlocked();
          // Step 1 of the desktop flow — the landing page. Sign-in (step 2)
          // and the terminal (step 3) follow exactly like the browser app.
          window.location.assign("/landing");
        }
        // Invalid / expired / already-used token → stay on the current page
        // (the gate); the desktop user simply unlocks normally.
      } catch {
        // Network blip — stay on the gate, nothing is claimed.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [redeem]);

  return null;
}
