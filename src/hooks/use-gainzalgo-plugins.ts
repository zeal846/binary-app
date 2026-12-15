import { useCallback, useEffect, useState } from "react";
import {
  addGainzPlugin,
  loadGainzPlugins,
  notifyGainzPluginsChanged,
  parseGainzPluginZip,
  removeGainzPlugin,
  type GainzPlugin,
} from "@/lib/gainzalgo-plugins";

export function useGainzPlugins() {
  const [plugins, setPlugins] = useState<GainzPlugin[]>(() => loadGainzPlugins());

  useEffect(() => {
    const sync = () => setPlugins(loadGainzPlugins());
    window.addEventListener("storage", sync);
    window.addEventListener("gainzalgo-plugins-changed", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("gainzalgo-plugins-changed", sync);
    };
  }, []);

  const install = useCallback(async (file: File) => {
    const buffer = await file.arrayBuffer();
    const plugin = await parseGainzPluginZip(buffer, file.name);
    addGainzPlugin(plugin);
    notifyGainzPluginsChanged();
    setPlugins(loadGainzPlugins());
    return plugin;
  }, []);

  const uninstall = useCallback((id: string) => {
    removeGainzPlugin(id);
    notifyGainzPluginsChanged();
    setPlugins(loadGainzPlugins());
  }, []);

  const refresh = useCallback(() => setPlugins(loadGainzPlugins()), []);

  return { plugins, install, uninstall, refresh };
}
