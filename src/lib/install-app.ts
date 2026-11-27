// ---------------------------------------------------------------------------
// PWA install — capture the browser's beforeinstallprompt and trigger it from
// the account menu's "Install the app" shortcut. The capture function takes
// the event source so tests can dispatch a real synthetic event (jsdom has no
// install prompt of its own) without mocking any module.
// ---------------------------------------------------------------------------

export type InstallPromptEvent = Event & {
  prompt?: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export interface AppInstallState {
  supported: boolean;
  install: () => Promise<"prompted" | "unsupported">;
}

let deferred: InstallPromptEvent | null = null;

/** Registers the beforeinstallprompt listener; returns an unsubscribe fn. */
export function listenForInstallPrompt(
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
  onSupported?: (supported: boolean) => void,
): () => void {
  const handler = (e: Event) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    onSupported?.(true);
  };
  target.addEventListener("beforeinstallprompt", handler);
  return () => target.removeEventListener("beforeinstallprompt", handler);
}

/** Fire the deferred install prompt (if the browser offered one). */
export async function promptInstall(): Promise<"prompted" | "unsupported"> {
  const evt = deferred;
  if (!evt?.prompt) return "unsupported";
  try {
    await evt.prompt();
    await evt.userChoice?.catch(() => null);
  } finally {
    // The prompt is single-use; clear it so a retry reports unsupported and
    // the fallback hint shows.
    deferred = null;
  }
  return "prompted";
}
