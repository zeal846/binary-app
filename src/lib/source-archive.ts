/**
 * Source archive — collects the project's real source tree (as the built app
 * genuinely ships it) into the operator's "Download source code" export.
 *
 * The raw text of every file is inlined at BUILD time through Vite's
 * `import.meta.glob(..., { query: "?raw" })`, and this module is only loaded
 * via a dynamic import from the account menu — so the archive data costs the
 * main bundle nothing and only lands in a lazy chunk when the operator
 * actually clicks the export. Nothing is fetched from the network and nothing
 * is simulated: the bytes are the exact source strings in the repo.
 *
 * Secrets are excluded by construction (no dotfiles, no .env*, no lockfiles)
 * AND by an explicit deny filter, so the export can never leak a key.
 */

import { createZip, type ZipEntry } from "./zip";

export interface SourceFile {
  /** Project-relative path, e.g. "src/lib/zip.ts". */
  path: string;
  /** Raw UTF-8 file content. */
  content: string;
}

/** Top folder inside the downloaded archive. */
export const SOURCE_ARCHIVE_ROOT = "binary-ai-source";

/** Defensive per-file cap (source files are a few KB; nothing legit is near this). */
export const MAX_SOURCE_FILE_BYTES = 2_000_000;

/** Defensive total cap before zipping. */
export const MAX_SOURCE_TOTAL_BYTES = 20_000_000;

/**
 * Paths never included in an export — secrets, VCS metadata, build output,
 * dependencies and lockfiles (regenerable, huge, and not source).
 */
const EXCLUDED_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.|$)/, // any .env file
  /(^|\/)\.(git|svn|hg)(\/|$)/, // VCS internals
  /(^|\/)(node_modules|dist|build|\.vite)(\/|$)/, // deps + build output
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|bun\.lock)$/, // lockfiles
  /(^|\/)\.(?!env)[A-Za-z0-9_-]+$/, // remaining dotfiles (.gitignore, .DS_Store, …)
];

/** True when a project path must never enter the export. */
export function isExcludedSourcePath(path: string): boolean {
  const normalized = path.replace(/^\/+/, "");
  return EXCLUDED_PATH_PATTERNS.some((re) => re.test(normalized));
}

/**
 * The source tree as inlined by Vite: every text file under /src plus the
 * root-level configs (package.json, vite.config.ts, tsconfig*.json,
 * index.html, …). `*` never crosses `/` in glob syntax, so the root pattern
 * cannot pull in directories.
 */
const RAW_SRC_FILES = import.meta.glob(
  "/src/**/*.{ts,tsx,js,mjs,jsx,css,html,json,md,txt,svg}",
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const RAW_ROOT_FILES = import.meta.glob("/*.{ts,tsx,js,mjs,json,html}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * Every exportable source file, sorted by path for a stable archive. Runs in
 * the browser (or any Vite-aware runtime) where the raw maps above exist.
 */
export function collectSourceFiles(): SourceFile[] {
  const merged = new Map<string, string>();
  for (const [key, content] of Object.entries({ ...RAW_ROOT_FILES, ...RAW_SRC_FILES })) {
    const path = key.replace(/^\/+/, "");
    if (typeof content !== "string") continue;
    if (isExcludedSourcePath(path)) continue;
    if (content.length > MAX_SOURCE_FILE_BYTES) continue;
    merged.set(path, content);
  }
  const files = [...merged.entries()]
    .map(([path, content]) => ({ path, content }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (files.length === 0) {
    throw new Error("No source files found — nothing to export.");
  }
  const total = files.reduce((s, f) => s + f.content.length, 0);
  if (total > MAX_SOURCE_TOTAL_BYTES) {
    throw new Error("Source tree exceeds the export size cap.");
  }
  return files;
}

/** Assemble the exportable source into a ready-to-download ZIP. */
export function buildSourceZip(): { bytes: Uint8Array; files: SourceFile[] } {
  const files = collectSourceFiles();
  const entries: ZipEntry[] = files.map((f) => ({
    name: `${SOURCE_ARCHIVE_ROOT}/${f.path}`,
    content: f.content,
  }));
  return { bytes: createZip(entries), files };
}

/** Download filename with a UTC date stamp, e.g. binary-ai-source-2026-10-12.zip. */
export function sourceZipFilename(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10);
  return `${SOURCE_ARCHIVE_ROOT}-${stamp}.zip`;
}
