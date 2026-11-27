import { useEffect } from "react";

/**
 * Global "S" shortcut — opens the balance-sync editor for the active account
 * (demo/live), pre-filled with the last known balance. Balances live on the
 * terminal, so the shortcut works from anywhere on the dashboard. It targets
 * the balance card's pencil button (via `data-balance-sync`), which opens the
 * editor without touching the cabinet.
 */
export function useBalanceSyncShortcut(accountType: "demo" | "live") {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      document
        .querySelector<HTMLElement>(`[data-balance-sync="${accountType}"]`)
        ?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accountType]);
}
