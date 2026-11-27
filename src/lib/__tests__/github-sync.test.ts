import { describe, expect, it } from "vitest";
import {
  MAX_SYNC_FILES,
  MAX_SYNC_TOTAL_BYTES,
  buildSyncTree,
  sanitizeSyncPath,
} from "../github-sync";

describe("sanitizeSyncPath", () => {
  it("normalizes leading slashes and backslashes to repo-relative form", () => {
    expect(sanitizeSyncPath("/src/lib/zip.ts")).toBe("src/lib/zip.ts");
    expect(sanitizeSyncPath("src\\lib\\zip.ts")).toBe("src/lib/zip.ts");
    expect(sanitizeSyncPath("  src/lib/zip.ts  ")).toBe("src/lib/zip.ts");
  });

  it("accepts ordinary project paths", () => {
    expect(sanitizeSyncPath("package.json")).toBe("package.json");
    expect(sanitizeSyncPath("src/convex/_generated/api.d.ts")).toBe(
      "src/convex/_generated/api.d.ts",
    );
  });

  it("rejects traversal, dotfiles, secrets, lockfiles and build output", () => {
    expect(sanitizeSyncPath("../secrets.ts")).toBeNull();
    expect(sanitizeSyncPath("src/../../etc/passwd")).toBeNull();
    expect(sanitizeSyncPath("src/./lib/x.ts")).toBeNull();
    expect(sanitizeSyncPath(".gitignore")).toBeNull();
    expect(sanitizeSyncPath(".env")).toBeNull();
    expect(sanitizeSyncPath(".env.local")).toBeNull();
    expect(sanitizeSyncPath("src/.env.production")).toBeNull();
    expect(sanitizeSyncPath("package-lock.json")).toBeNull();
    expect(sanitizeSyncPath("bun.lockb")).toBeNull();
    expect(sanitizeSyncPath("node_modules/evil/index.js")).toBeNull();
    expect(sanitizeSyncPath("dist/bundle.js")).toBeNull();
    expect(sanitizeSyncPath("")).toBeNull();
    expect(sanitizeSyncPath("src/my file.ts")).toBeNull(); // unsafe chars
  });
});

describe("buildSyncTree", () => {
  const file = (path: string, content = "x") => ({ path, content });

  it("rejects an empty payload", () => {
    const r = buildSyncTree([]);
    expect(r.ok).toBe(false);
  });

  it("rejects more than the file cap", () => {
    const r = buildSyncTree(
      Array.from({ length: MAX_SYNC_FILES + 1 }, (_, i) => file(`f${i}.ts`)),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Too many files");
  });

  it("rejects an oversized total payload", () => {
    const big = "x".repeat(MAX_SYNC_TOTAL_BYTES);
    const r = buildSyncTree([file("a.ts", big), file("b.ts", big)]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("too large");
  });

  it("drops unsafe paths but keeps the safe ones", () => {
    const r = buildSyncTree([
      file("src/lib/zip.ts"),
      file(".env", "SECRET=1"),
      file("../escape.ts"),
      file("package.json"),
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tree.map((e) => e.path)).toEqual(["package.json", "src/lib/zip.ts"]);
      expect(r.tree.every((e) => e.mode === "100644" && e.type === "blob")).toBe(true);
    }
  });

  it("rejects the payload when EVERY path is unsafe", () => {
    const r = buildSyncTree([file(".env"), file("node_modules/x.js")]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("rejected");
  });

  it("de-duplicates by path (last write wins) and sorts for a stable commit", () => {
    const r = buildSyncTree([
      file("b.ts", "old"),
      file("a.ts", "a1"),
      file("b.ts", "new"),
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tree).toEqual([
        { path: "a.ts", mode: "100644", type: "blob", content: "a1" },
        { path: "b.ts", mode: "100644", type: "blob", content: "new" },
      ]);
    }
  });
});
