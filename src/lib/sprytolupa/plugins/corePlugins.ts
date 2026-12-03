import type { Map } from 'maplibre-gl';
import type { LensPlugin } from '../pluginRegistry';

const wmsParams = 'SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}';
const parcelsUrl = `https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaEwidencjiGruntow?${wmsParams}&LAYERS=dzialki,numery_dzialek`;
const utilitiesUrl = 'https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu';

function removeLayersAndSources(map: Map, ids: string[]) {
  for (const id of ids) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  for (const id of ids) {
    if (map.getSource(id)) map.removeSource(id);
  }
}

export const dzialkiXray: LensPlugin = {
  id: 'dzialki-xray',
  name: 'Działki i uzbrojenie terenu',
  category: 'custom',
  enabled: false,
  mount(map) {
    map.addSource('dzialki-xray-parcels', {
      type: 'raster',
      tiles: [parcelsUrl],
      tileSize: 256,
      attribution: 'GUGiK KIEG',
    });
    map.addLayer({
      id: 'dzialki-xray-parcels',
      type: 'raster',
      source: 'dzialki-xray-parcels',
      paint: { 'raster-opacity': 0.9 },
    });
    map.addSource('dzialki-xray-utilities', {
      type: 'raster',
      tiles: [`${utilitiesUrl}?${wmsParams}&LAYERS=przewod_elektroenergetyczny,przewod_wodociagowy,przewod_gazowy,przewod_kanalizacyjny`],
      tileSize: 256,
      attribution: 'GUGiK KIUT',
    });
    map.addLayer({
      id: 'dzialki-xray-utilities',
      type: 'raster',
      source: 'dzialki-xray-utilities',
      paint: { 'raster-opacity': 0.85 },
    });
  },
  unmount(map) {
    removeLayersAndSources(map, ['dzialki-xray-utilities', 'dzialki-xray-parcels']);
  },
};

export const naturaRelief: LensPlugin = {
  id: 'natura-relief',
  name: 'Relief i geologia',
  category: 'terrain',
  enabled: false,
  mount(map) {
    map.addSource('natura-relief-dem', {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 15,
      attribution: 'AWS Terrain Tiles',
    });
    map.addLayer({
      id: 'natura-relief-dem',
      type: 'hillshade',
      source: 'natura-relief-dem',
      paint: {
        'hillshade-exaggeration': 0.85,
        'hillshade-shadow-color': '#022c22',
        'hillshade-highlight-color': '#ecfdf5',
      },
    });
    map.addSource('natura-relief-geology', {
      type: 'raster',
      tiles: ['https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: 'Macrostrat',
    });
    map.addLayer({
      id: 'natura-relief-geology',
      type: 'raster',
      source: 'natura-relief-geology',
      paint: { 'raster-opacity': 0.32 },
    });
  },
  unmount(map) {
    removeLayersAndSources(map, ['natura-relief-geology', 'natura-relief-dem']);
  },
};

export const energiaNegatyw: LensPlugin = {
  id: 'energia-negatyw',
  name: 'Nocne światła i sieć energetyczna',
  category: 'energy',
  enabled: false,
  mount(map) {
    map.addSource('energia-negatyw-lights', {
      type: 'raster',
      tiles: ['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png'],
      tileSize: 256,
      maxzoom: 8,
      attribution: 'NASA GIBS',
    });
    map.addLayer({
      id: 'energia-negatyw-lights',
      type: 'raster',
      source: 'energia-negatyw-lights',
      paint: { 'raster-opacity': 0.55 },
    });
    map.addSource('energia-negatyw-grid', {
      type: 'raster',
      tiles: [`${utilitiesUrl}?${wmsParams}&LAYERS=przewod_elektroenergetyczny`],
      tileSize: 256,
      attribution: 'GUGiK KIUT',
    });
    map.addLayer({
      id: 'energia-negatyw-grid',
      type: 'raster',
      source: 'energia-negatyw-grid',
      minzoom: 13,
      paint: { 'raster-opacity': 0.92 },
    });
  },
  unmount(map) {
    removeLayersAndSources(map, ['energia-negatyw-grid', 'energia-negatyw-lights']);
  },
};
