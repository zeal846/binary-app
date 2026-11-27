/**
 * GitHub sync — pure validation + tree-building for the operator's
 * "GitHub sync" export. The Convex action (src/convex/githubSync.ts) pushes
 * the SAME source tree the download export zips, as one commit, through
 * GitHub's Git Data API (tree → commit → ref update, fast-forward only).
 *
 * Everything here is deterministic and side-effect free so the rules that
 * guard the remote repository — path safety, secret exclusion, size caps —
 * are unit-tested directly.
 */

export interface SyncFileInput {
  path: string;
  content: string;
}

export interface SyncTreeEntry {
  path: string;
  mode: "100644";
  type: "blob";
  content: string;
}

/** Hard caps — one commit must stay far inside Convex's 16MB action-arg limit. */
export const MAX_SYNC_FILES = 500;
export const MAX_SYNC_TOTAL_BYTES = 4_000_000;

export const DEFAULT_COMMIT_MESSAGE = "Sync from Binary AI operator console";

/** Same secret/metadata exclusions the download export enforces. */
const EXCLUDED_SYNC_PATHS: RegExp[] = [
  /(^|\/)\.env(\.|$)/,
  /(^|\/)\.(git|svn|hg)(\/|$)/,
  /(^|\/)(node_modules|dist|build|\.vite)(\/|$)/,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|bun\.lock)$/,
  /(^|\/)\.(?!env)[A-Za-z0-9_-]+$/,
];

/**
 * Normalize a path to a repo-relative, forward-slash form — or null when the
 * path may never be pushed (traversal, absolute, dotfile, secret, or any
 * character outside a conservative safe set).
 */
export function sanitizeSyncPath(rawPath: string): string | null {
  const path = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!path) return null;
  if (path.includes("..")) return null;
  if (path.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  if (!/^[A-Za-z0-9._\-/]+$/.test(path)) return null;
  for (const re of EXCLUDED_SYNC_PATHS) {
    if (re.test(path)) return null;
  }
  return path;
}

export type SyncTreeResult =
  | { ok: true; tree: SyncTreeEntry[] }
  | { ok: false; error: string };

/**
 * Validate the operator's file set into a GitHub tree payload: sanitized,
 * de-duplicated (last write wins), sorted for a stable commit, and capped.
 * Any empty set or oversized payload is rejected with a human-readable error
 * instead of being silently truncated — the operator must know exactly what
 * went to the remote.
 */
export function buildSyncTree(files: SyncFileInput[]): SyncTreeResult {
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, error: "No files supplied for the sync." };
  }
  if (files.length > MAX_SYNC_FILES) {
    return {
      ok: false,
      error: `Too many files (${files.length}) — the sync is capped at ${MAX_SYNC_FILES}.`,
    };
  }
  const byPath = new Map<string, string>();
  let totalBytes = 0;
  for (const file of files) {
    const path = sanitizeSyncPath(file.path);
    if (path === null) continue; // unsafe/excluded paths never reach the remote
    if (typeof file.content !== "string") continue;
    totalBytes += file.content.length;
    byPath.set(path, file.content);
  }
  if (byPath.size === 0) {
    return { ok: false, error: "Every supplied path was rejected — nothing to sync." };
  }
  if (totalBytes > MAX_SYNC_TOTAL_BYTES) {
    return {
      ok: false,
      error: `Source payload too large (${totalBytes} chars) — capped at ${MAX_SYNC_TOTAL_BYTES}.`,
    };
  }
  const tree: SyncTreeEntry[] = [...byPath.entries()]
    .map(([path, content]) => ({ path, mode: "100644" as const, type: "blob" as const, content }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { ok: true, tree };
}
