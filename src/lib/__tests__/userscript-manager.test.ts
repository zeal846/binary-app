import { describe, expect, it, vi } from "vitest";
import {
  autoOpenUserscriptEditor,
  detectUserscriptManagers,
} from "@/lib/userscript-manager";

describe("detectUserscriptManagers", () => {
  it("detects nothing on a plain page", () => {
    const state = detectUserscriptManagers({});
    expect(state.detected).toEqual([]);
    expect(state.canAutoOpen).toBe(false);
  });

  it("detects Violentmonkey via window.external.Violentmonkey", () => {
    const state = detectUserscriptManagers({
      external: { Violentmonkey: { version: "2.30.2" } },
    });
    expect(state.detected).toEqual(["violentmonkey"]);
    expect(state.canAutoOpen).toBe(false);
  });

  it("detects Violentmonkey via the legacy ExternalAPI and can auto-open", () => {
    const state = detectUserscriptManagers({
      ExternalAPI: { open: vi.fn() },
    });
    expect(state.detected).toEqual(["violentmonkey"]);
    expect(state.canAutoOpen).toBe(true);
  });

  it("detects Tampermonkey via the tampermonkey global", () => {
    const state = detectUserscriptManagers({
      tampermonkey: { onMessage: () => undefined },
    });
    expect(state.detected).toEqual(["tampermonkey"]);
    expect(state.canAutoOpen).toBe(false);
  });

  it("detects both managers when both are installed", () => {
    const state = detectUserscriptManagers({
      external: { Violentmonkey: { version: "2.30.2" } },
      tampermonkey: {},
      ExternalAPI: { open: vi.fn() },
    });
    expect(state.detected).toEqual(["violentmonkey", "tampermonkey"]);
    expect(state.canAutoOpen).toBe(true);
  });

  it("never throws on hostile window shapes", () => {
    const state = detectUserscriptManagers({
      external: null,
      ExternalAPI: "not-an-object",
      tampermonkey: undefined,
    } as unknown as { external: unknown });
    expect(state.detected).toEqual([]);
    expect(state.canAutoOpen).toBe(false);
  });
});

describe("autoOpenUserscriptEditor", () => {
  it("calls ExternalAPI.open with name, code and position", () => {
    const open = vi.fn();
    const opened = autoOpenUserscriptEditor(
      { ExternalAPI: { open } },
      "overlay.user.js",
      "// ==UserScript==\n…",
    );
    expect(opened).toBe(true);
    expect(open).toHaveBeenCalledWith(
      "overlay.user.js",
      "// ==UserScript==\n…",
      "end",
    );
  });

  it("returns false when no manager can receive pre-pasted code", () => {
    const opened = autoOpenUserscriptEditor(
      { tampermonkey: {} },
      "overlay.user.js",
      "…",
    );
    expect(opened).toBe(false);
  });

  it("returns false when open throws", () => {
    const open = vi.fn().mockImplementation(() => {
      throw new Error("blocked");
    });
    const opened = autoOpenUserscriptEditor(
      { ExternalAPI: { open } },
      "overlay.user.js",
      "…",
    );
    expect(opened).toBe(false);
  });
});
