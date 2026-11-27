/**
 * Userscript-manager integration — powers the "Auto copy & paste script"
 * button in the Overlay Script panel.
 *
 * Browser reality, feature-detected (never assumed):
 *  · Violentmonkey exposes an external API to pages: `window.external`
 *    carries a `Violentmonkey` key (version + isInstalled). The legacy
 *    `window.ExternalAPI.open(name, code, position)` API opens Violentmonkey's
 *    script editor with the code ALREADY pasted — the only manager that lets
 *    us truly auto-paste.
 *  · Tampermonkey injects a `tampermonkey` global on pages (detectable), but
 *    offers no page API to pre-fill its editor — the button auto-copies and
 *    points the user at its new-script editor.
 *  · Greasemonkey exposes nothing to pages, so it can never be detected here.
 *
 * Everything is wrapped so a weird or blocked `window` never throws.
 */

export type UserscriptManager = "violentmonkey" | "tampermonkey" | "scriptvault";

export interface UserscriptManagerState {
  /** Installed managers detected on the current page. */
  detected: UserscriptManager[];
  /** True when an installed manager can receive the script pre-pasted. */
  canAutoOpen: boolean;
}

interface ManagerWindow {
  external?: unknown;
  ExternalAPI?: unknown;
  tampermonkey?: unknown;
  scriptvault?: unknown;
  __scriptvault__?: unknown;
  SV?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** Detect installed userscript managers on a page (injectable for tests). */
export function detectUserscriptManagers(win: ManagerWindow): UserscriptManagerState {
  const detected: UserscriptManager[] = [];
  let canAutoOpen = false;

  try {
    // Violentmonkey — current API lives on `window.external` under a
    // "Violentmonkey" key; the legacy page API was `window.ExternalAPI`.
    const vmOnExternal = asRecord(win.external)?.["Violentmonkey"] ?? null;
    const legacyApi = asRecord(win.ExternalAPI);
    if (vmOnExternal !== null || legacyApi !== null) {
      detected.push("violentmonkey");
    }
    if (typeof legacyApi?.open === "function") {
      canAutoOpen = true;
    }
  } catch {
    // `window.external` access can throw in exotic embeddings — ignore.
  }

  try {
    if (win.tampermonkey !== undefined && win.tampermonkey !== null) {
      detected.push("tampermonkey");
    }
  } catch {
    // ignore
  }

  try {
    // ScriptVault — Tampermonkey-compatible Manifest V3 manager.
    // Exposes globals under various names depending on version.
    if (
      win.scriptvault !== undefined ||
      win.__scriptvault__ !== undefined ||
      win.SV !== undefined
    ) {
      detected.push("scriptvault");
    }
  } catch {
    // ignore
  }

  return { detected, canAutoOpen };
}

/**
 * Open the manager's script editor with the code pre-pasted. Currently only
 * Violentmonkey's legacy External API supports this. Returns true when the
 * editor was opened.
 */
export function autoOpenUserscriptEditor(
  win: ManagerWindow,
  name: string,
  code: string,
): boolean {
  try {
    const legacyApi = asRecord(win.ExternalAPI);
    const open = legacyApi?.["open"];
    if (typeof open === "function") {
      (open as (n: string, c: string, position?: string) => void)(
        name,
        code,
        "end",
      );
      return true;
    }
  } catch {
    // fall through — the caller falls back to clipboard guidance
  }
  return false;
}
