/**
 * Balance Bridge formatting helpers — pure functions shared by the bridge
 * panel, the overlay-script panel and their tests. Kept out of the component
 * files so those modules only export components (fast refresh).
 */

/**
 * HTTP-actions origin for a Convex functions URL.
 * Functions API host (.convex.cloud) ≠ HTTP actions host (.convex.site).
 */
export function httpOrigin(backendUrl: string | null | undefined): string {
  const base = (
    backendUrl && backendUrl.length
      ? backendUrl
      : typeof window !== "undefined"
        ? window.location.origin
        : ""
  ).replace(/\/+$/, "");
  if (/\.convex\.cloud$/i.test(base)) {
    return base.replace(/\.convex\.cloud$/i, ".convex.site");
  }
  return base;
}

/** Mask a bridge token for display: `abcdef…7890`. */
export function maskToken(token: string): string {
  if (token.length <= 12) return "••••••••";
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}
