// External indicator plugins for the GainzAlgo charts, delivered as ZIP files.
//
// A plugin ZIP must contain a `manifest.json` file (at the archive root or in
// any folder) describing one indicator. The manifest shape is:
//
//   {
//     "id": "my-indicator",
//     "name": "My Indicator",
//     "version": "1.0.0",
//     "description": "optional",
//     "strategy": {
//       "csi": 0.6,
//       "rsiThreshold": 65,
//       "candleDeltaLength": 6,
//       "noRepeat": true,
//       "tpSl": { "multiplier": 1.5, "rrr": "1:2", "precision": 2 }  // or null
//     }
//   }
//
// Strategy fields may also be placed at the top level of the manifest instead
// of under "strategy". Plugins are stored locally in the browser; no signal is
// invented — they reuse the same GainzAlgo preset rules with their parameters.

import { strFromU8, unzipSync } from "fflate";
import type { GainzStrategy, GainzTpSlConfig, GainzRrr } from "./gainzalgo-indicators";
import { getGainzStrategy } from "./gainzalgo-indicators";

export interface GainzPlugin {
  id: string;
  name: string;
  version?: string;
  description?: string;
  strategy: GainzStrategy;
  fileName?: string;
  installedAt: number;
}

const STORAGE_KEY = "gainzalgo.plugins.v1";

const VALID_RRR: GainzRrr[] = ["1:1", "2:3", "1:2", "1:4"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateTpSl(raw: unknown): GainzTpSlConfig | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) throw new Error("Plugin tpSl must be an object or null.");
  const multiplier = Number(raw.multiplier);
  const rrr = raw.rrr as GainzRrr;
  const precision = Number(raw.precision);
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    throw new Error("Plugin tpSl.multiplier must be a positive number.");
  }
  if (!VALID_RRR.includes(rrr)) {
    throw new Error(`Plugin tpSl.rrr must be one of ${VALID_RRR.join(", ")}.`);
  }
  if (!Number.isFinite(precision) || precision < 0 || precision > 8) {
    throw new Error("Plugin tpSl.precision must be 0-8.");
  }
  return { multiplier, rrr, precision };
}

function validateStrategy(raw: unknown): GainzStrategy {
  if (!isRecord(raw)) throw new Error("Plugin strategy must be an object.");
  const csi = Number(raw.csi);
  const rsiThreshold = Number(raw.rsiThreshold);
  const candleDeltaLength = Number(raw.candleDeltaLength);
  const noRepeat = Boolean(raw.noRepeat);
  if (!Number.isFinite(csi) || csi < 0 || csi > 1) {
    throw new Error("Plugin csi must be a number between 0 and 1.");
  }
  if (!Number.isFinite(rsiThreshold) || rsiThreshold < 1 || rsiThreshold > 99) {
    throw new Error("Plugin rsiThreshold must be between 1 and 99.");
  }
  if (
    !Number.isFinite(candleDeltaLength) ||
    candleDeltaLength < 1 ||
    candleDeltaLength > 50
  ) {
    throw new Error("Plugin candleDeltaLength must be between 1 and 50.");
  }
  const tpSl = validateTpSl(raw.tpSl);
  return {
    id: "", // filled by caller
    name: "", // filled by caller
    csi,
    rsiThreshold,
    candleDeltaLength,
    noRepeat,
    tpSl,
  };
}

export function validateGainzPluginManifest(
  raw: unknown,
  fallbackId?: string,
): GainzPlugin {
  if (!isRecord(raw)) throw new Error("Plugin manifest must be a JSON object.");
  const idRaw =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim()
      : fallbackId;
  if (!idRaw) throw new Error("Plugin manifest is missing an id.");
  const name =
    typeof raw.name === "string" && raw.name.trim().length > 0
      ? raw.name.trim()
      : idRaw;
  const version =
    typeof raw.version === "string" ? raw.version.trim() : undefined;
  const description =
    typeof raw.description === "string" ? raw.description.trim() : undefined;

  let strategySource: unknown = raw.strategy;
  if (!strategySource) {
    // Allow top-level strategy fields.
    strategySource = {
      csi: raw.csi,
      rsiThreshold: raw.rsiThreshold,
      candleDeltaLength: raw.candleDeltaLength,
      noRepeat: raw.noRepeat,
      tpSl: raw.tpSl,
    };
    const ss = strategySource as Record<string, unknown>;
    if (
      ss.csi === undefined &&
      ss.rsiThreshold === undefined &&
      ss.candleDeltaLength === undefined
    ) {
      throw new Error("Plugin manifest is missing strategy parameters.");
    }
  }
  const strategy = validateStrategy(strategySource);
  strategy.id = idRaw;
  strategy.name = name;

  return {
    id: idRaw,
    name,
    version,
    description,
    strategy,
    installedAt: Date.now(),
  };
}

export function loadGainzPlugins(): GainzPlugin[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: GainzPlugin[] = [];
    for (const item of parsed) {
      try {
        const plugin = validateGainzPluginManifest(item);
        // preserve installedAt if present
        if (isRecord(item) && typeof item.installedAt === "number") {
          plugin.installedAt = item.installedAt;
        }
        if (isRecord(item) && typeof item.fileName === "string") {
          plugin.fileName = item.fileName;
        }
        out.push(plugin);
      } catch {
        // Skip corrupt entries.
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveGainzPlugins(plugins: GainzPlugin[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(plugins));
  } catch {
    // ignore
  }
}

export function addGainzPlugin(plugin: GainzPlugin): GainzPlugin[] {
  const current = loadGainzPlugins();
  const idx = current.findIndex((p) => p.id === plugin.id);
  const next = [...current];
  if (idx >= 0) {
    next[idx] = { ...plugin, installedAt: current[idx].installedAt };
  } else {
    next.push(plugin);
  }
  saveGainzPlugins(next);
  return next;
}

export function removeGainzPlugin(id: string): GainzPlugin[] {
  const next = loadGainzPlugins().filter((p) => p.id !== id);
  saveGainzPlugins(next);
  return next;
}

export async function parseGainzPluginZip(
  buffer: ArrayBuffer,
  fileName?: string,
): Promise<GainzPlugin> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch {
    throw new Error("The file is not a valid ZIP archive.");
  }
  const manifestPath = Object.keys(files).find((p) => {
    const base = p.split("/").pop() ?? p;
    return base.toLowerCase() === "manifest.json";
  });
  if (!manifestPath) {
    throw new Error("ZIP archive must contain a manifest.json file.");
  }
  let text: string;
  try {
    text = strFromU8(files[manifestPath]);
  } catch {
    throw new Error("Could not read manifest.json from the ZIP archive.");
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("manifest.json is not valid JSON.");
  }
  const fallbackId = fileName
    ? fileName.replace(/\.zip$/i, "").trim()
    : undefined;
  const plugin = validateGainzPluginManifest(json, fallbackId);
  plugin.fileName = fileName;
  return plugin;
}

export const GAINZ_PLUGIN_EVENT = "gainzalgo-plugins-changed";

export function getGainzPlugin(id: string): GainzPlugin | null {
  return loadGainzPlugins().find((p) => p.id === id) ?? null;
}

export function resolveGainzStrategy(id: string): GainzStrategy | null {
  const plugin = getGainzPlugin(id);
  if (plugin) return plugin.strategy;
  return getGainzStrategy(id);
}

export function notifyGainzPluginsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(GAINZ_PLUGIN_EVENT));
  }
}
