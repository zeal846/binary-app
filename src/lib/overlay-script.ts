/**
 * Overlay Bridge script builder — turns the raw Violentmonkey userscript
 * template (src/lib/overlay-bridge.user.js) into a fully stamped script the
 * user copies into a userscript manager (Violentmonkey) on the browser where
 * their broker cabinet runs.
 *
 * The template is imported as raw text (Vite `?raw`) so the script itself
 * stays plain JS and stays readable; this module substitutes the three
 * placeholders:
 *
 *   @@BROKER_MATCHES@@  → one `@match` line per broker (root + subdomains)
 *   @@BRIDGE_TOKEN@@    → the user's per-user, rotatable bridge token
 *   @@BRIDGE_ORIGIN@@   → the HTTP origin of the backend (.convex.site / dev)
 */
import overlayTemplate from "./overlay-bridge.user.js?raw";
import { BROKERS } from "@/convex/lib/constants";

export interface OverlayScriptConfig {
  /** Per-user bridge token — embedded at build time. Rotating it later
   *  invalidates every already-installed copy of this script. */
  token: string;
  /** HTTP origin of the backend (httpOrigin() of VITE_CONVEX_URL). */
  origin: string;
}

/**
 * The exact `@match` lines for every supported broker cabinet: the root
 * domain plus its wildcard subdomains (deriv's cabinet lives on app.deriv.com,
 * instaforex's on cabinet.instaforex.org, and so on).
 */
export function brokerMatchLines(): string[] {
  const lines: string[] = [];
  for (const b of BROKERS) {
    lines.push(`*://${b.domain}/*`);
    lines.push(`*://*.${b.domain}/*`);
  }
  return lines;
}

/** True when the raw template still contains an unsubstituted placeholder. */
export function hasUnstampedPlaceholders(script: string): boolean {
  return (
    script.includes("@@BRIDGE_TOKEN@@") ||
    script.includes("@@BRIDGE_ORIGIN@@") ||
    script.includes("@@BRIDGE_ORIGIN_DOMAIN@@") ||
    script.includes("@@BROKER_MATCHES@@")
  );
}

/**
 * Build the complete userscript. The token must be a real generated bridge
 * token (>= 8 chars, no `@@` sentinel left over).
 */
/** ES2020-safe `replaceAll` — replaces every occurrence of `key` in `tpl`. */
function stamp(tpl: string, key: string, value: string): string {
  return tpl.split(key).join(value);
}

export function buildOverlayUserscript({
  token,
  origin,
}: OverlayScriptConfig): string {
  const matches = brokerMatchLines().join("\n// @match        ");
  const cleanOrigin = origin.replace(/\/+$/, "");
  // Extract the hostname from the origin for the @connect directive
  // e.g. "https://blissful-platypus-1.convex.cloud" → "blissful-platypus-1.convex.cloud"
  let originDomain = cleanOrigin;
  try {
    originDomain = new URL(cleanOrigin).hostname;
  } catch {
    // If it's already just a hostname, use as-is
    originDomain = cleanOrigin.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
  const stamped = stamp(
    stamp(
      stamp(
        stamp(
          overlayTemplate,
          "@@BROKER_MATCHES@@",
          matches,
        ),
        "@@BRIDGE_TOKEN@@",
        token.trim(),
      ),
      "@@BRIDGE_ORIGIN@@",
      cleanOrigin,
    ),
    "@@BRIDGE_ORIGIN_DOMAIN@@",
    originDomain,
  );
  if (hasUnstampedPlaceholders(stamped)) {
    throw new Error("Overlay template placeholders were not stamped.");
  }
  return stamped;
}

/** Suggested userscript filename for the download button. */
export const OVERLAY_SCRIPT_FILENAME = "binary-ai-overlay-bridge.user.js";
