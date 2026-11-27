import { describe, expect, it } from "vitest";
import {
  MAX_SOURCE_FILE_BYTES,
  SOURCE_ARCHIVE_ROOT,
  buildSourceZip,
  collectSourceFiles,
  isExcludedSourcePath,
  sourceZipFilename,
} from "../source-archive";

describe("isExcludedSourcePath", () => {
  it("excludes secrets, VCS internals, dependencies, build output and lockfiles", () => {
    for (const path of [
      ".env",
      ".env.local",
      "src/.env.production",
      ".git/config",
      "node_modules/react/index.js",
      "dist/bundle.js",
      "build/main.js",
      "package-lock.json",
      "bun.lockb",
      "yarn.lock",
      ".gitignore",
      ".DS_Store",
    ]) {
      expect(isExcludedSourcePath(path)).toBe(true);
    }
  });

  it("keeps ordinary source and config paths", () => {
    for (const path of [
      "src/lib/zip.ts",
      "src/convex/githubSync.ts",
      "package.json",
      "vite.config.ts",
      "index.html",
      "src/index.css",
    ]) {
      expect(isExcludedSourcePath(path)).toBe(false);
    }
  });
});

describe("collectSourceFiles / buildSourceZip", () => {
  it("collects the real inlined source tree (configs + src), sorted and filtered", () => {
    const files = collectSourceFiles();
    const paths = files.map((f) => f.path);

    // The export is non-empty and carries the genuine project files.
    expect(paths.length).toBeGreaterThan(50);
    expect(paths).toContain("package.json");
    expect(paths).toContain("vite.config.ts");
    expect(paths).toContain("src/lib/zip.ts");
    expect(paths).toContain("src/convex/githubSync.ts");

    // Sorted, deduplicated, and never carrying excluded paths or oversized blobs.
    expect(paths).toEqual([...paths].sort());
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.some((p) => isExcludedSourcePath(p))).toBe(false);
    expect(files.every((f) => f.content.length <= MAX_SOURCE_FILE_BYTES)).toBe(true);

    // The content is the REAL source text, not a placeholder.
    const zipSource = files.find((f) => f.path === "src/lib/zip.ts");
    expect(zipSource?.content).toContain("createZip");
  });

  it("builds a zip whose entries live under the archive root", () => {
    const { bytes, files } = buildSourceZip();
    expect(files.length).toBeGreaterThan(50);
    // Real ZIP local-file-header signature at offset 0.
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    // The archive root is the single top folder.
    const root = `${SOURCE_ARCHIVE_ROOT}/package.json`;
    const flat = new TextDecoder().decode(bytes);
    expect(flat).toContain(root);
  });

  it("stamps the download filename with the date", () => {
    expect(sourceZipFilename(new Date(Date.UTC(2026, 9, 12)))).toBe(
      `${SOURCE_ARCHIVE_ROOT}-2026-10-12.zip`,
    );
  });
});
