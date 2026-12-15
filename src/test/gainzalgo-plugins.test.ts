// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { zipSync, strToU8 } from "fflate";
import {
  parseGainzPluginZip,
  validateGainzPluginManifest,
  loadGainzPlugins,
  saveGainzPlugins,
  addGainzPlugin,
  removeGainzPlugin,
} from "@/lib/gainzalgo-plugins";

function makeZip(manifest: unknown, name = "manifest.json"): ArrayBuffer {
  const data = strToU8(JSON.stringify(manifest));
  const zipped = zipSync({ [name]: data });
  return zipped.buffer.slice(
    zipped.byteOffset,
    zipped.byteOffset + zipped.byteLength,
  ) as ArrayBuffer;
}

describe("GainzAlgo external indicator plugins", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("validates a manifest with a strategy object", () => {
    const plugin = validateGainzPluginManifest({
      id: "my-ind",
      name: "My Indicator",
      version: "1.0.0",
      strategy: {
        csi: 0.6,
        rsiThreshold: 65,
        candleDeltaLength: 6,
        noRepeat: true,
        tpSl: { multiplier: 1.5, rrr: "1:2", precision: 2 },
      },
    });
    expect(plugin.id).toBe("my-ind");
    expect(plugin.name).toBe("My Indicator");
    expect(plugin.strategy.csi).toBe(0.6);
    expect(plugin.strategy.rsiThreshold).toBe(65);
    expect(plugin.strategy.candleDeltaLength).toBe(6);
    expect(plugin.strategy.noRepeat).toBe(true);
    expect(plugin.strategy.tpSl).toMatchObject({
      multiplier: 1.5,
      rrr: "1:2",
      precision: 2,
    });
  });

  it("accepts top-level strategy fields", () => {
    const plugin = validateGainzPluginManifest({
      id: "top-level",
      csi: 0.4,
      rsiThreshold: 55,
      candleDeltaLength: 3,
      noRepeat: false,
      tpSl: null,
    });
    expect(plugin.strategy.csi).toBe(0.4);
    expect(plugin.strategy.tpSl).toBeNull();
  });

  it("rejects manifests missing strategy", () => {
    expect(() => validateGainzPluginManifest({ id: "x" })).toThrow();
  });

  it("rejects invalid csi", () => {
    expect(() =>
      validateGainzPluginManifest({
        id: "x",
        strategy: {
          csi: 2,
          rsiThreshold: 50,
          candleDeltaLength: 5,
          noRepeat: false,
          tpSl: null,
        },
      }),
    ).toThrow();
  });

  it("parses a plugin from a ZIP archive", async () => {
    const buffer = makeZip({
      id: "zip-ind",
      name: "Zip Indicator",
      strategy: {
        csi: 0.55,
        rsiThreshold: 60,
        candleDeltaLength: 4,
        noRepeat: true,
        tpSl: null,
      },
    });
    const plugin = await parseGainzPluginZip(buffer, "zip-ind.zip");
    expect(plugin.id).toBe("zip-ind");
    expect(plugin.fileName).toBe("zip-ind.zip");
    expect(plugin.strategy.name).toBe("Zip Indicator");
  });

  it("finds manifest.json in a subfolder", async () => {
    const data = strToU8(
      JSON.stringify({
        id: "nested",
        strategy: {
          csi: 0.5,
          rsiThreshold: 50,
          candleDeltaLength: 5,
          noRepeat: false,
          tpSl: null,
        },
      }),
    );
    const zipped = zipSync({ "plugin/manifest.json": data });
    const buffer = zipped.buffer.slice(
      zipped.byteOffset,
      zipped.byteOffset + zipped.byteLength,
    ) as ArrayBuffer;
    const plugin = await parseGainzPluginZip(buffer);
    expect(plugin.id).toBe("nested");
  });

  it("rejects a ZIP without manifest.json", async () => {
    const zipped = zipSync({ "readme.txt": strToU8("hi") });
    const buffer = zipped.buffer.slice(
      zipped.byteOffset,
      zipped.byteOffset + zipped.byteLength,
    ) as ArrayBuffer;
    await expect(parseGainzPluginZip(buffer)).rejects.toThrow(/manifest/);
  });

  it("rejects an invalid ZIP", async () => {
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    await expect(parseGainzPluginZip(buffer)).rejects.toThrow(/ZIP/);
  });

  it("stores and removes plugins in localStorage", () => {
    const plugin = validateGainzPluginManifest({
      id: "stored",
      strategy: {
        csi: 0.5,
        rsiThreshold: 50,
        candleDeltaLength: 5,
        noRepeat: false,
        tpSl: null,
      },
    });
    addGainzPlugin(plugin);
    expect(loadGainzPlugins().map((p) => p.id)).toContain("stored");
    removeGainzPlugin("stored");
    expect(loadGainzPlugins().map((p) => p.id)).not.toContain("stored");
  });

  it("dedupes by id on add", () => {
    const p1 = validateGainzPluginManifest({
      id: "dup",
      name: "First",
      strategy: {
        csi: 0.5,
        rsiThreshold: 50,
        candleDeltaLength: 5,
        noRepeat: false,
        tpSl: null,
      },
    });
    const p2 = validateGainzPluginManifest({
      id: "dup",
      name: "Second",
      strategy: {
        csi: 0.6,
        rsiThreshold: 60,
        candleDeltaLength: 6,
        noRepeat: true,
        tpSl: null,
      },
    });
    addGainzPlugin(p1);
    addGainzPlugin(p2);
    const stored = loadGainzPlugins().filter((p) => p.id === "dup");
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe("Second");
  });

  it("loadGainzPlugins skips corrupt entries", () => {
    localStorage.setItem(
      "gainzalgo.plugins.v1",
      JSON.stringify([{ garbage: true }, { id: "ok", csi: 0.5, rsiThreshold: 50, candleDeltaLength: 5, noRepeat: false, tpSl: null }]),
    );
    const loaded = loadGainzPlugins();
    expect(loaded.map((p) => p.id)).toContain("ok");
  });

  it("saveGainzPlugins round-trips", () => {
    const plugin = validateGainzPluginManifest({
      id: "rt",
      strategy: {
        csi: 0.5,
        rsiThreshold: 50,
        candleDeltaLength: 5,
        noRepeat: false,
        tpSl: null,
      },
    });
    saveGainzPlugins([plugin]);
    expect(loadGainzPlugins()[0].id).toBe("rt");
  });
});
