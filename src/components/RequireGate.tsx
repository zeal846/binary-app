import { isGateUnlocked } from "@/lib/gate-session";
import type { ReactNode } from "react";
import { Navigate } from "react-router";

/**
 * Guards the landing page: `/landing` is only visible to sessions that
 * successfully unlocked the Gate at `/` (terminal operator passphrase or
 * subscriber pass code). A direct URL hit without that unlock is redirected
 * back to the Gate screen.
 */
export function RequireGate({ children }: { children: ReactNode }) {
  if (!isGateUnlocked()) {
    return <Navigate to="/" replace />;
  }
  return children;
}
