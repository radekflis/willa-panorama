import { Protocol } from "pmtiles";
import type { LensPlugin } from "../../../src/lib/sprytolupa/pluginRegistry";

export const MAURITANIA_USGS_SOURCES = [
  {
    id: "usgs_prism_ii_2015",
    name: "USGS PRISM-II Phase V Mauritania",
    vintage: "2015",
    caveat: null,
    format: "geojson",
    url: "https://pubs.usgs.gov/publication/ofr20131280"
  },
  {
    id: "usgs_mauritania_geology_2015",
    name: "Geologic Map of Mauritania Phase V",
    vintage: "2015",
    caveat: null,
    format: "pmtiles",
    url: "https://www.usgs.gov/publications/geologic-map-mauritania-phase-v-deliverables-51a-51b-and-51c"
  },
  {
    id: "usgs_africa_mineral_infra",
    name: "USGS Geospatial Data for Africa",
    vintage: "multi-year",
    caveat: null,
    format: "geojson",
    url: "https://www.usgs.gov/data/compilation-geospatial-data-gis-mineral-industries-and-related-infrastructure-africa"
  },
  {
    id: "usgs_mrds_legacy",
    name: "USGS MRDS",
    vintage: "do 2011",
    caveat: "Systematyczne aktualizacje zakończone w 2011 r.",
    format: "geojson",
    url: "https://mrdata.usgs.gov/mrds"
  }
] as const;

let pmtilesRegistered = false;

export const mauritaniaMineralsPlugin: LensPlugin = {
  id: "mauritania-minerals",
  name: "Mauretania — Surowce i Geologia (USGS)",
  category: "data",
  enabled: false,
  registerProtocols(maplibregl) {
    if (pmtilesRegistered) return;
    const protocol = new Protocol();
    maplibregl.addProtocol("pmtiles", protocol.tile);
    pmtilesRegistered = true;
  },
  async mount(map) {
    const pmtilesUrl = process.env.NEXT_PUBLIC_MAURITANIA_PMTILES_URL;
    const sourceLayer = process.env.NEXT_PUBLIC_MAURITANIA_PMTILES_SOURCE_LAYER;
    if (pmtilesUrl && sourceLayer && !map.getSource("mauritania-geology")) {
      map.addSource("mauritania-geology", {
        type: "vector",
        url: pmtilesUrl.startsWith("pmtiles://") ? pmtilesUrl : `pmtiles://${pmtilesUrl}`,
        attribution: "USGS"
      });
      map.addLayer({
        id: "mauritania-geology-fill",
        type: "fill",
        source: "mauritania-geology",
        "source-layer": sourceLayer,
        paint: { "fill-color": "#c98348", "fill-opacity": 0.45 }
      });
    }

    const geojsonUrl = process.env.NEXT_PUBLIC_MAURITANIA_GEOJSON_URL || "/data/mauritania-sample.geojson";
    try {
      const response = await fetch(geojsonUrl);
      if (!response.ok) return;
      const data = await response.json();
      if (!data || !["FeatureCollection", "Feature"].includes(data.type)) return;
      if (map.getSource("mauritania-minerals-geojson")) return;
      map.addSource("mauritania-minerals-geojson", { type: "geojson", data, attribution: "USGS" });
      map.addLayer({
        id: "mauritania-minerals-polygons",
        type: "fill",
        source: "mauritania-minerals-geojson",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "#d69d4c", "fill-opacity": 0.45 }
      });
      map.addLayer({
        id: "mauritania-minerals-lines",
        type: "line",
        source: "mauritania-minerals-geojson",
        filter: ["==", ["geometry-type"], "LineString"],
        paint: { "line-color": "#e4a64e", "line-width": 2 }
      });
      map.addLayer({
        id: "mauritania-minerals-points",
        type: "circle",
        source: "mauritania-minerals-geojson",
        filter: ["==", ["geometry-type"], "Point"],
        paint: { "circle-radius": 4, "circle-color": "#e4a64e", "circle-stroke-color": "#fff", "circle-stroke-width": 1 }
      });
    } catch {
      return;
    }
  },
  unmount(map) {
    for (const id of ["mauritania-minerals-points", "mauritania-minerals-lines", "mauritania-minerals-polygons", "mauritania-geology-fill"]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const id of ["mauritania-minerals-geojson", "mauritania-geology"]) {
      if (map.getSource(id)) map.removeSource(id);
    }
  }
};
