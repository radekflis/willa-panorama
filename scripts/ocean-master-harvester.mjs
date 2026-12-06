import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
let stats = { arcgis: 0, gbif: 0, zenodo: 0, ckan: 0, erddap: 0 };

async function flushRows(rows, bucket) {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const { error } = await supabase
      .from("spatial_sources")
      .upsert(chunk, { onConflict: "endpoint_url,layer_name", ignoreDuplicates: true });
    if (!error) stats[bucket] += chunk.length;
  }
}

function makeEwkt(minx, miny, maxx, maxy) {
  minx = Math.max(-180, Math.min(180, minx));
  maxx = Math.max(-180, Math.min(180, maxx));
  miny = Math.max(-90, Math.min(90, miny));
  maxy = Math.max(-90, Math.min(90, maxy));
  if (![minx, miny, maxx, maxy].every(Number.isFinite) || minx >= maxx || miny >= maxy) return null;
  return `SRID=4326;POLYGON((${minx} ${miny},${maxx} ${miny},${maxx} ${maxy},${minx} ${maxy},${minx} ${miny}))`;
}

// ============================================================================
// FILAR 1: GBIF (100 000+ naukowych baz przyrodniczych, flory, fauny, pylenia)
// ============================================================================
async function runGbifHarvester(maxDatasets = 120000) {
  console.log("\n[FILAR 1: GBIF] Start pobierania katalogów przyrodniczych...");
  const limit = 300;
  for (let offset = 0; offset < maxDatasets; offset += limit) {
    try {
      const res = await fetch(
        `https://api.gbif.org/v1/dataset/search?limit=${limit}&offset=${offset}`,
        { headers: { "User-Agent": "SprytoLupaOcean/1.0" }, signal: AbortSignal.timeout(15000) }
      );
      if (!res.ok) break;
      const json = await res.json();
      const results = json?.results || [];
      if (results.length === 0) break;

      const rows = [];
      for (const ds of results) {
        if (!ds.key || !ds.title) continue;
        const cov = ds.geographicCoverages?.[0]?.boundingBox;
        const ewkt = cov
          ? makeEwkt(cov.minLongitude, cov.minLatitude, cov.maxLongitude, cov.maxLatitude)
          : makeEwkt(-180, -85, 180, 85);
        if (!ewkt) continue;

        rows.push({
          protocol: "GBIF_API",
          endpoint_url: `https://api.gbif.org/v1/occurrence/search?datasetKey=${ds.key}`,
          layer_name: String(ds.key),
          title: String(ds.title).slice(0, 220),
          description: String(ds.description || ds.type || "").replace(/<[^>]+>/g, " ").slice(0, 600),
          country_code: String(ds.publishingCountry || "GLB").slice(0, 3).toUpperCase(),
          bbox: ewkt,
          is_active: true
        });
      }
      await flushRows(rows, "gbif");
      if (offset % 6000 === 0) {
        console.log(`  [GBIF] offset=${offset} | zapisano łącznie: ${stats.gbif}`);
      }
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  console.log(`[FILAR 1: GBIF] Koniec. Łącznie: ${stats.gbif}`);
}

// ============================================================================
// FILAR 2: ZENODO (Naukowe zbiory GeoJSON / Geopackage / KML z całego świata)
// ============================================================================
async function runZenodoHarvester() {
  console.log("\n[FILAR 2: ZENODO] Start pobierania zbiorów naukowych z geometrią...");
  const queries = ["geojson", "shapefile", "geopackage", "geology", "mining", "climate", "hydrology", "biodiversity"];
  for (const q of queries) {
    for (let page = 1; page <= 25; page++) {
      try {
        const res = await fetch(
          `https://zenodo.org/api/records?q=${encodeURIComponent(q)}&type=dataset&size=100&page=${page}`,
          { headers: { "User-Agent": "SprytoLupaOcean/1.0" }, signal: AbortSignal.timeout(15000) }
        );
        if (!res.ok) break;
        const hits = (await res.json())?.hits?.hits || [];
        if (hits.length === 0) break;

        const rows = [];
        for (const h of hits) {
          const meta = h.metadata || {};
          const geoFile = (h.files || []).find((f) => /\.(geojson|json|kml|gpkg)$/i.test(f.key || ""));
          const endpoint = geoFile?.links?.self || h.links?.self;
          if (!endpoint) continue;

          const loc = meta.locations?.[0];
          const ewkt = loc && Number.isFinite(loc.lon) && Number.isFinite(loc.lat)
            ? makeEwkt(loc.lon - 0.5, loc.lat - 0.5, loc.lon + 0.5, loc.lat + 0.5)
            : makeEwkt(-180, -85, 180, 85);

          rows.push({
            protocol: "ZENODO_DATASET",
            endpoint_url: String(endpoint).split("?")[0],
            layer_name: String(h.id),
            title: String(meta.title || `Zenodo #${h.id}`).slice(0, 220),
            description: String(meta.description || "").replace(/<[^>]+>/g, " ").slice(0, 600),
            country_code: "GLB",
            bbox: ewkt,
            is_active: true
          });
        }
        await flushRows(rows, "zenodo");
      } catch {
        break;
      }
    }
    console.log(`  [ZENODO] temat="${q}" | zapisano łącznie: ${stats.zenodo}`);
  }
}

// ============================================================================
// FILAR 3: GŁĘBOKIE DRZEWA ARCGIS (do 3 000 unikalnych serwerów ?f=pjson)
// ============================================================================
function mercatorToWgs84(x, y) {
  const lon = (x * 180) / 20037508.34;
  const lat = (Math.atan(Math.exp((y * Math.PI) / 20037508.34)) * 360) / Math.PI - 90;
  return [lon, lat];
}

function normalizeExtent(ext) {
  if (!ext) return null;
  let { xmin, ymin, xmax, ymax } = ext;
  [xmin, ymin, xmax, ymax] = [Number(xmin), Number(ymin), Number(xmax), Number(ymax)];
  if ([xmin, ymin, xmax, ymax].some((n) => !Number.isFinite(n))) return null;
  const wkid = ext.spatialReference?.latestWkid || ext.spatialReference?.wkid;
  if (wkid === 3857 || wkid === 102100 || wkid === 102113 || Math.abs(xmin) > 180 || Math.abs(xmax) > 180) {
    if (wkid && ![3857, 102100, 102113, 4326, 4269].includes(wkid)) return null;
    [xmin, ymin] = mercatorToWgs84(xmin, ymin);
    [xmax, ymax] = mercatorToWgs84(xmax, ymax);
  }
  return makeEwkt(xmin, ymin, xmax, ymax);
}

async function getPjson(url) {
  try {
    const sep = url.includes("?") ? "&" : "?";
    const res = await fetch(`${url}${sep}f=pjson`, {
      headers: { "User-Agent": "SprytoLupaOcean/1.0" },
      signal: AbortSignal.timeout(7000)
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && !data.error ? data : null;
  } catch {
    return null;
  }
}

async function runDeepArcgisTrees(maxServers = 3000) {
  console.log(`\n[FILAR 3: ARCGIS TREES] Wyciągam do ${maxServers} unikalnych serwerów z bazy...`);
  const roots = new Set([
    "https://cbdgmapa.pgi.gov.pl/arcgis/rest/services",
    "https://mapy.isok.gov.pl/arcgis/rest/services",
    "https://services.ga.gov.au/gis/rest/services",
    "https://mrdata.usgs.gov/arcgis/rest/services",
    "https://gis.eea.europa.eu/arcgis/rest/services"
  ]);

  let from = 0;
  while (roots.size < maxServers && from < 95000) {
    const { data, error } = await supabase
      .from("spatial_sources")
      .select("endpoint_url")
      .eq("protocol", "ARCGIS_REST")
      .range(from, from + 999);
    if (error || !data || data.length === 0) break;
    for (const row of data) {
      const m = String(row.endpoint_url || "").match(/^(https?:\/\/[^?#]+?\/rest\/services)/i);
      if (m) roots.add(m[1].replace(/\/+$/, ""));
      if (roots.size >= maxServers) break;
    }
    from += 1000;
  }

  const serverList = Array.from(roots);
  console.log(`  [ARCGIS TREES] Skanuję ${serverList.length} serwerów (równoległość: 16)...`);
  let idx = 0;

  const workers = Array.from({ length: 16 }, async () => {
    while (idx < serverList.length) {
      const rootUrl = serverList[idx++];
      const rows = [];
      const queue = [""];
      const visited = new Set();

      while (queue.length > 0 && visited.size < 35) {
        const folder = queue.shift();
        if (visited.has(folder)) continue;
        visited.add(folder);

        const meta = await getPjson(folder ? `${rootUrl}/${folder}` : rootUrl);
        if (!meta) continue;
        for (const sf of meta.folders || []) {
          const next = folder ? `${folder}/${sf}` : sf;
          if (!visited.has(next)) queue.push(next);
        }

        const services = (meta.services || [])
          .filter((s) => s.type === "FeatureServer" || s.type === "MapServer")
          .slice(0, 60);

        for (const svc of services) {
          const svcUrl = `${rootUrl}/${svc.name}/${svc.type}`;
          const svcMeta = await getPjson(svcUrl);
          if (!svcMeta) continue;
          if (svc.type === "MapServer" && !String(svcMeta.capabilities || "").includes("Query")) continue;

          const ewkt = normalizeExtent(svcMeta.fullExtent || svcMeta.initialExtent);
          if (!ewkt) continue;

          for (const lyr of (svcMeta.layers || []).filter((l) => !l.subLayerIds).slice(0, 30)) {
            rows.push({
              protocol: "ARCGIS_REST",
              endpoint_url: svcUrl,
              layer_name: String(lyr.id ?? 0),
              title: String(lyr.name || svc.name).slice(0, 220),
              description: String(svcMeta.serviceDescription || svcMeta.description || "")
                .replace(/<[^>]+>/g, " ")
                .slice(0, 600),
              country_code: "GLB",
              bbox: ewkt,
              is_active: true
            });
          }
          if (rows.length >= 250) await flushRows(rows.splice(0, rows.length), "arcgis");
        }
      }
      await flushRows(rows, "arcgis");
      if (idx % 50 === 0) {
        console.log(`  [ARCGIS TREES] serwer ${idx}/${serverList.length} | zapisano: ${stats.arcgis}`);
      }
    }
  });

  await Promise.all(workers);
  console.log(`[FILAR 3: ARCGIS TREES] Koniec. Łącznie: ${stats.arcgis}`);
}

// ============================================================================
// START: RÓWNOLEGŁE WYPEŁNIANIE OCEANU
// ============================================================================
console.log("=== START: MASTER OCEAN HARVESTER (GBIF + ZENODO + ARCGIS TREES) ===");
await Promise.all([
  runGbifHarvester(120000),
  runZenodoHarvester(),
  runDeepArcgisTrees(3000)
]);
console.log("=== ZAKOŃCZONO MASTER OCEAN HARVESTER ===", JSON.stringify(stats));
