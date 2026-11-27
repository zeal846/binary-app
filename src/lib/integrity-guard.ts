/**
 * Lightweight production-only integrity guard.
 *
 * Honest threat model: any client-side web app can have its HTML/JS copied by
 * a scraper or "clone this site" tool — no script can fully prevent that. The
 * REAL protections are structural and live elsewhere:
 *
 *   - the backend (all broker logic, activation, encryption, balances,
 *     alerts, mail + Telegram) runs server-side in Convex and NEVER ships to
 *     the browser — a cloned page gets an empty shell;
 *   - every secret (API keys, operator passphrase, activation passwords,
 *     bridge tokens) stays in the Convex env / encrypted backend rows, never
 *     in the bundle or the repo;
 *   - index.html carries `noindex, nofollow` so search engines and cache
 *     scrapers are told not to index or follow the app;
 *   - the production bundle is minified by Vite with no source maps.
 *
 * What this module adds: after the genuine app mounts it stamps the root node
 * with a marker and watches for that marker being wiped (a scraper replacing
 * the whole shell, or a "clone" page swapping the DOM out). If that happens
 * it surfaces a console warning + a dismissible banner instead of silently
 * letting a fake shell present itself as the app.
 */
const ROOT_MARKER = "data-binary-ai";
const ROOT_MARKER_VALUE = "genuine";

export function stampAppRoot(): void {
  const root = document.getElementById("root");
  if (root) root.setAttribute(ROOT_MARKER, ROOT_MARKER_VALUE);
}

export function initIntegrityGuard(): void {
  // Dev-mode guard only — production behavior is the same but this keeps the
  // console clean while working locally.
  if (import.meta.env.DEV) return;

  console.log(
    "%cBINARY AI %c· Gold OTC binary terminal — genuine build",
    "background:#111;color:#f5c451;font-weight:800;padding:2px 6px;border-radius:4px",
    "color:#71717a;padding-left:4px",
  );

  const root = document.getElementById("root");
  if (!root) return;

  let warned = false;
  const warn = () => {
    if (warned) return;
    warned = true;
    console.warn(
      "[BINARY AI] The app shell looks tampered with or replaced — this may be an unofficial copy. " +
        "Load the app from the official URL. The genuine build stamps #root with " +
        `${ROOT_MARKER}="${ROOT_MARKER_VALUE}".`,
    );
    const banner = document.createElement("div");
    banner.setAttribute("role", "alert");
    banner.style.cssText =
      "position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
      "max-width:92vw;background:#1c1917;border:1px solid #f5c45155;color:#fde68a;" +
      "font:600 12px/1.5 ui-sans-serif,system-ui,sans-serif;padding:10px 14px;" +
      "border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.45);";
    banner.textContent =
      "This looks like an unofficial copy of the BINARY AI app. Load it from the official URL.";
    const close = document.createElement("button");
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "×";
    close.style.cssText =
      "margin-left:10px;background:none;border:none;color:#f5c451;font-size:16px;cursor:pointer;";
    close.addEventListener("click", () => banner.remove());
    banner.appendChild(close);
    document.body.appendChild(banner);
  };

  const observer = new MutationObserver(() => {
    if (root.getAttribute(ROOT_MARKER) !== ROOT_MARKER_VALUE) {
      warn();
      observer.disconnect();
    }
  });
  observer.observe(root, { attributes: true, childList: true, subtree: true });

  // Stamp AFTER the app has mounted its root content so React re-renders
  // never race the marker; if the marker is gone on a later mutation, warn.
  const stamp = () => {
    if (root.getAttribute(ROOT_MARKER) !== ROOT_MARKER_VALUE) {
      root.setAttribute(ROOT_MARKER, ROOT_MARKER_VALUE);
    }
  };
  stamp();
  window.setTimeout(stamp, 250);
}
