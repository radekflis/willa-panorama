import * as maplibregl from 'maplibre-gl';
import { mauritaniaMineralsPlugin } from '../../../lib/sprytolupa/plugins/mauritaniaMinerals';

export interface LensPlugin {
  id: string;
  name: string;
  category: 'terrain' | 'energy' | 'history' | 'nature' | 'data' | 'custom';
  enabled?: boolean;
  registerProtocols?: (maplibregl: typeof import('maplibre-gl')) => void;
  mount: (map: import('maplibre-gl').Map) => void | Promise<void>;
  unmount: (map: import('maplibre-gl').Map) => void;
  onViewportChange?: (map: import('maplibre-gl').Map, state: { lng: number; lat: number; zoom: number }) => void;
}

const registeredProtocols = new WeakSet<LensPlugin>();
export const registeredLensPlugins: LensPlugin[] = [mauritaniaMineralsPlugin];

export function createPluginHost(map: maplibregl.Map, plugins: LensPlugin[]) {
  type Viewport = { lng: number; lat: number; zoom: number };
  type Entry = { plugin: LensPlugin; enabled: boolean; mounted: boolean; mounting: boolean };
  const entries = new Map<string, Entry>();
  let destroyed = false;
  let viewport: Viewport | undefined;

  const unmount = (entry: Entry) => {
    try {
      entry.plugin.unmount(map);
    } catch (error) {
      console.error(`Nie udało się odmontować wtyczki ${entry.plugin.id}:`, error);
    }
    entry.mounted = false;
  };

  const notify = (entry: Entry) => {
    if (!viewport || !entry.mounted || !entry.enabled || destroyed) return;
    try {
      entry.plugin.onViewportChange?.(map, viewport);
    } catch (error) {
      console.error(`Błąd aktualizacji widoku wtyczki ${entry.plugin.id}:`, error);
    }
  };

  const mount = (entry: Entry) => {
    if (destroyed || !entry.enabled || entry.mounted || entry.mounting) return;
    try {
      if (entry.plugin.registerProtocols && !registeredProtocols.has(entry.plugin)) {
        entry.plugin.registerProtocols(maplibregl);
        registeredProtocols.add(entry.plugin);
      }
    } catch (error) {
      entry.enabled = false;
      console.error(`Nie udało się zarejestrować protokołów wtyczki ${entry.plugin.id}:`, error);
      return;
    }

    const finishMount = () => {
      entry.mounting = false;
      entry.mounted = true;
      if (destroyed || !entry.enabled) unmount(entry);
      else notify(entry);
    };
    const failMount = (error: unknown) => {
      entry.mounting = false;
      entry.enabled = false;
      console.error(`Nie udało się zamontować wtyczki ${entry.plugin.id}:`, error);
      unmount(entry);
    };
    try {
      entry.mounting = true;
      const result = entry.plugin.mount(map);
      if (result) Promise.resolve(result).then(finishMount, failMount);
      else finishMount();
    } catch (error) {
      failMount(error);
    }
  };

  for (const plugin of [...plugins, ...registeredLensPlugins.filter((registered) => !plugins.some((plugin) => plugin.id === registered.id))]) {
    if (entries.has(plugin.id)) {
      console.error(`Powtórzony identyfikator wtyczki soczewki: ${plugin.id}`);
      continue;
    }
    const entry = { plugin, enabled: plugin.enabled !== false, mounted: false, mounting: false };
    entries.set(plugin.id, entry);
    mount(entry);
  }

  return {
    setEnabled(id: string, enabled: boolean) {
      const entry = entries.get(id);
      if (!entry || destroyed) {
        console.error(`Nie można przełączyć wtyczki soczewki: ${id}`);
        return;
      }
      entry.enabled = enabled;
      if (enabled) mount(entry);
      else if (entry.mounted) unmount(entry);
    },
    onViewportChange(state: Viewport) {
      if (destroyed) return;
      viewport = state;
      entries.forEach(notify);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      entries.forEach((entry) => {
        entry.enabled = false;
        if (entry.mounted) unmount(entry);
      });
    },
  };
}
