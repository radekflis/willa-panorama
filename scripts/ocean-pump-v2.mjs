import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const MAX_NEW_RECORDS = Number(process.argv[2] || 180000);
let stats = { arcgisHub: 0, zenodo: 0, ckan: 0 };

function totalInserted() {
  return stats.arcgisHub + stats.zenodo + stats.ckan;
}

async function flushRows(rows, bucket) {
  if (rows.length === 0 || totalInserted() >= MAX_NEW_RECORDS) return;
  for (let i = 0; i < rows.length; i += 200) {
    if (totalInserted() >= MAX_NEW_RECORDS) break;
    const chunk = rows.slice(i, i + 200);
    const { error } = await supabase
      .from("spatial_sources")
      .upsert(chunk, { onConflict: "endpoint_url,layer_name", ignoreDuplicates: true });
    if (!error) stats[bucket] += chunk.length;
  }
}

function makeEwkt(minx, miny, maxx, maxy) {
  minx = Math.max(-180, Math.min(180, Number(minx)));
  maxx = Math.max(-180, Math.min(180, Number(maxx)));
  miny = Math.max(-90, Math.min(90, Number(miny)));
  maxy = Math.max(-90, Math.min(90, Number(maxy)));
  if (![minx, miny, maxx, maxy].every(Number.isFinite) || minx >= maxx || miny >= maxy) return null;
  return `SRID=4326;POLYGON((${minx} ${miny},${maxx} ${miny},${maxx} ${maxy},${minx} ${maxy},${minx} ${miny}))`;
}

// ============================================================================
// FILAR 1: ARCGIS HUB — FALA 2 (35 nowych tematów pod siatkę warstw)
// ============================================================================
const HUB_TOPICS = [
  "mining", "copper", "lithium", "gold", "minerals", "geology", "soil",
  "solar", "wind", "energy", "power", "battery", "hydrology", "groundwater",
  "climate", "temperature", "rainfall", "flood", "earthquake", "volcano",
  "biodiversity", "forest", "wildlife", "protected", "pollution", "air quality",
  "zoning", "parcel", "cadastre", "tax", "demographics", "health", "infrastructure",
  "africa", "kenya", "ethiopia", "spain", "canary", "brazil", "india", "japan", "poland", "germany"
];

async function runArcgisHubWave2() {
  console.log(`\n[FILAR 1: ARCGIS HUB V2] Start (${HUB_TOPICS.length} tematów)...`);
  for (const topic of HUB_TOPICS) {
    if (totalInserted() >= MAX_NEW_RECORDS) break;
    let nextUrl = `https://hub.arcgis.com/api/v3/datasets?q=${encodeURIComponent(topic)}&page[size]=100`;
    let pages = 0;

    while (nextUrl && pages < 30 && totalInserted() < MAX_NEW_RECORDS) {
      pages++;
      try {
        const res = await fetch(nextUrl, {
          headers: { "User-Agent": "SprytoLupaPumpV2/1.0" },
          signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) break;
        const json = await res.json();
        const items = json?.data || [];
        if (items.length === 0) break;

        const rows = [];
        for (const item of items) {
          const a = item.attributes || {};
          const url = String(a.url || "").trim();
          if (!url || !/\/rest\/services/i.test(url)) continue;

          const ext = a.extent?.coordinates;
          const ewkt =
            Array.isArray(ext) && ext.length === 2 && Array.isArray(ext[0]) && Array.isArray(ext[1])
              ? makeEwkt(ext[0][0], ext[0][1], ext[1][0], ext[1][1])
              : null;
          if (!ewkt) continue;

          const layerMatch = url.match(/\/(\d+)\/?$/);
          const layerName = layerMatch ? layerMatch[1] : "0";
          const endpointUrl = url.replace(/\/\d+\/?$/, "");

          rows.push({
            protocol: "ARCGIS_REST",
            endpoint_url: endpointUrl,
            layer_name: layerName,
            title: String(a.name || a.title || topic).slice(0, 220),
            description: String(a.description || a.searchDescription || "")
              .replace(/<[^>]+>/g, " ")
              .slice(0, 600),
            country_code: "GLB",
            bbox: ewkt,
            is_active: true
          });
        }

        await flushRows(rows, "arcgisHub");
        nextUrl = json?.links?.next || null;
      } catch {
        break;
      }
    }
    console.log(`  [HUB V2] temat="${topic}" | łącznie Hub: ${stats.arcgisHub} | suma pompy: ${totalInserted()}`);
  }
}

// ============================================================================
// FILAR 2: ZENODO (Naprawiony limit size=25 dla API anonimowego)
// ============================================================================
async function runZenodoFixed() {
  console.log("\n[FILAR 2: ZENODO FIXED] Start pobierania zbiorów naukowych...");
  const queries = [
    "geojson", "geopackage", "shapefile", "geology", "mining", "climate",
    "hydrology", "biodiversity", "soil", "ecology", "demographics", "energy"
  ];
  for (const q of queries) {
    if (totalInserted() >= MAX_NEW_RECORDS) break;
    for (let page = 1; page <= 40; page++) {
      if (totalInserted() >= MAX_NEW_RECORDS) break;
      try {
        const res = await fetch(
          `https://zenodo.org/api/records?q=${encodeURIComponent(q)}&type=dataset&size=25&page=${page}`,
          { headers: { "User-Agent": "SprytoLupaPumpV2/1.0" }, signal: AbortSignal.timeout(15000) }
        );
        if (!res.ok) break;
        const hits = (await res.json())?.hits?.hits || [];
        if (hits.length === 0) break;

        const rows = [];
        for (const h of hits) {
          const meta = h.metadata || {};
          const geoFile = (h.files || []).find((f) => /\.(geojson|json|kml|gpkg|zip)$/i.test(f.key || ""));
          const endpoint = geoFile?.links?.self || h.links?.self;
          if (!endpoint) continue;

          const loc = meta.locations?.[0];
          const ewkt =
            loc && Number.isFinite(loc.lon) && Number.isFinite(loc.lat)
              ? makeEwkt(loc.lon - 0.5, loc.lat - 0.5, loc.lon + 0.5, loc.lat + 0.5)
              : makeEwkt(-180, -85, 180, 85);
          if (!ewkt) continue;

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
        await new Promise((r) => setTimeout(r, 350));
      } catch {
        break;
      }
    }
    console.log(`  [ZENODO] temat="${q}" | łącznie Zenodo: ${stats.zenodo}`);
  }
}

// ============================================================================
// FILAR 3: GLOBALNE PORTALE CKAN (Tylko czyste BBOX, bez fałszywych globali)
// ============================================================================
const CKAN_PORTALS = [
  { name: "Data.gov (US)", base: "https://catalog.data.gov", cc: "US" },
  { name: "Open Canada", base: "https://open.canada.ca/data", cc: "CA" },
  { name: "Data.gov.au", base: "https://data.gov.au/data", cc: "AU" },
  { name: "Data.gov.uk", base: "https://data.gov.uk", cc: "UK" },
  { name: "GovData (DE)", base: "https://www.govdata.de/ckan", cc: "DE" },
  { name: "Datos.gob.es (ES)", base: "https://datos.gob.es", cc: "ES" },
  { name: "Dados.gov.br (BR)", base: "https://dados.gov.br", cc: "BR" },
  { name: "Data.gov.jp (JP)", base: "https://www.data.go.jp/data", cc: "JP" }
];

function extractCkanEwkt(ds) {
  for (const ex of ds.extras || []) {
    if (ex.key === "spatial" && ex.value) {
      try {
        const g = JSON.parse(ex.value);
        const nums = JSON.stringify(g.coordinates || []).match(/-?\d+(\.\d+)?/g)?.map(Number) || [];
        const lons = nums.filter((_, i) => i % 2 === 0);
        const lats = nums.filter((_, i) => i % 2 === 1);
        if (lons.length && lats.length) {
          return makeEwkt(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats));
        }
      } catch {}
    }
  }
  return null;
}

async function runCkanClean() {
  console.log("\n[FILAR 3: CKAN CLEAN] Start skanowania portali krajowych...");
  for (const portal of CKAN_PORTALS) {
    if (totalInserted() >= MAX_NEW_RECORDS) break;
    for (let start = 0; start < 3000; start += 200) {
      if (totalInserted() >= MAX_NEW_RECORDS) break;
      try {
        const url = `${portal.base}/api/3/action/package_search?fq=res_format:(GeoJSON%20OR%20geojson%20OR%20WFS%20OR%20wfs)&rows=200&start=${start}`;
        const res = await fetch(url, {
          headers: { "User-Agent": "SprytoLupaPumpV2/1.0" },
          signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) break;
        const datasets = (await res.json())?.result?.results || [];
        if (datasets.length === 0) break;

        const rows = [];
        for (const ds of datasets) {
          const ewkt = extractCkanEwkt(ds);
          if (!ewkt) continue; // Higiena BBOX: odrzucamy zbiory bez własnego zasięgu

          for (const r of ds.resources || []) {
            const fmt = String(r.format || "").toUpperCase();
            const rUrl = String(r.url || "").trim();
            if (!rUrl || (!fmt.includes("WFS") && !fmt.includes("GEOJSON") && !rUrl.toLowerCase().endsWith(".geojson"))) {
              continue;
            }
            rows.push({
              protocol: fmt.includes("WFS") ? "OGC_WFS" : "GEOJSON_FILE",
              endpoint_url: rUrl.split("?")[0],
              layer_name: String(r.name || r.id || "default").slice(0, 250),
              title: String(ds.title || ds.name || "CKAN Layer").slice(0, 220),
              description: String(ds.notes || "").replace(/<[^>]+>/g, " ").slice(0, 600),
              country_code: portal.cc,
              bbox: ewkt,
              is_active: true
            });
          }
        }
        await flushRows(rows, "ckan");
      } catch {
        break;
      }
    }
    console.log(`  [CKAN] ${portal.name} | łącznie CKAN: ${stats.ckan}`);
  }
}

console.log(`=== START: OCEAN PUMP V2 (limit bezpieczny: +${MAX_NEW_RECORDS} rekordów) ===`);
await Promise.all([runArcgisHubWave2(), runZenodoFixed(), runCkanClean()]);
console.log("=== ZAKOŃCZONO OCEAN PUMP V2 ===", JSON.stringify(stats));
