import * as maplibregl from 'maplibre-gl';

export function configureMapWorker() {
  maplibregl.setWorkerUrl(`/api/sprytolupa/map-worker?v=${encodeURIComponent(maplibregl.getVersion())}`);
}
