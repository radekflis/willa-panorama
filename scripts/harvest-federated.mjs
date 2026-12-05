import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
let totalSaved = 0;

async function flushRows(rows) {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { error } = await supabase
      .from("spatial_sources")
      .upsert(chunk, { onConflict: "endpoint_url,layer_name", ignoreDuplicates: true });
    if (!error) totalSaved += chunk.length;
  }
}

// 1. ERDDAP: tysiące zbiorów oceanograficznych, klimatycznych i telemetrycznych
const ERDDAP_NODES = [
  { name: "NOAA CoastWatch", base: "https://coastwatch.pfeg.noaa.gov/erddap", cc: "GLB" },
  { name: "NOAA Upwell", base: "https://upwell.pfeg.noaa.gov/erddap", cc: "GLB" },
  { name: "IFREMER France", base: "https://erddap.ifremer.fr/erddap", cc: "EU" },
  { name: "Irish Marine Inst", base: "https://erddap.marine.ie/erddap", cc: "IE" }
];

async function harvestErddap() {
  for (const node of ERDDAP_NODES) {
    console.log(`\n[ERDDAP] Pobieram katalog: ${node.name}...`);
    try {
      const res = await fetch(`${node.base}/info/index.json?page=1&itemsPerPage=2000`, {
        headers: { "User-Agent": "SprytoLupaFederated/1.0" },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) {
        console.log(`  [ERDDAP] ${node.name} -> HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      const cols = json?.table?.columnNames || [];
      const dataRows = json?.table?.rows || [];
      const idxId = cols.indexOf("Dataset ID");
      const idxTitle = cols.indexOf("Title");
      const idxSummary = cols.indexOf("Summary");
      const idxTabledap = cols.indexOf("tabledap");

      const rows = [];
      for (const r of dataRows) {
        const dsId = r[idxId];
        const tdUrl = r[idxTabledap];
        if (!dsId || !tdUrl) continue;

        rows.push({
          protocol: "ERDDAP",
          endpoint_url: `${node.base}/tabledap/${dsId}.geoJson`,
          layer_name: String(dsId).slice(0, 250),
          title: String(r[idxTitle] || dsId).slice(0, 220),
          description: String(r[idxSummary] || "").slice(0, 600),
          country_code: node.cc,
          bbox: "SRID=4326;POLYGON((-180 -90,180 -90,180 90,-180 90,-180 -90))",
          is_active: true
        });
      }
      await flushRows(rows);
      console.log(`  [ERDDAP] ${node.name} -> przetworzono ${rows.length} zbiorów (łącznie: ${totalSaved})`);
    } catch (err) {
      console.log(`  [ERDDAP] ${node.name} -> błąd: ${err?.message || err}`);
    }
  }
}

// 2. CKAN: główne krajowe portale Open Data (GeoJSON + WFS)
const CKAN_PORTALS = [
  { name: "Data.gov (US)", base: "https://catalog.data.gov", cc: "US" },
  { name: "Open Canada", base: "https://open.canada.ca/data", cc: "CA" },
  { name: "Data.gov.au", base: "https://data.gov.au/data", cc: "AU" },
  { name: "Data.gov.uk", base: "https://data.gov.uk", cc: "UK" }
];

function bboxFromSpatialExtra(ds) {
  for (const ex of ds.extras || []) {
    if (ex.key === "spatial" && ex.value) {
      try {
        const g = JSON.parse(ex.value);
        const nums = JSON.stringify(g.coordinates || []).match(/-?\d+(\.\d+)?/g)?.map(Number) || [];
        const lons = nums.filter((_, i) => i % 2 === 0);
        const lats = nums.filter((_, i) => i % 2 === 1);
        if (lons.length && lats.length) {
          const minx = Math.max(-180, Math.min(...lons));
          const maxx = Math.min(180, Math.max(...lons));
          const miny = Math.max(-90, Math.min(...lats));
          const maxy = Math.min(90, Math.max(...lats));
          if (minx < maxx && miny < maxy) return [minx, miny, maxx, maxy];
        }
      } catch {}
    }
  }
  return null;
}

async function harvestCkan() {
  for (const portal of CKAN_PORTALS) {
    console.log(`\n[CKAN] Skanuję: ${portal.name}...`);
    let portalCount = 0;
    for (let start = 0; start < 2000; start += 200) {
      try {
        const url = `${portal.base}/api/3/action/package_search?fq=res_format:(GeoJSON%20OR%20geojson%20OR%20WFS%20OR%20wfs)&rows=200&start=${start}`;
        const res = await fetch(url, {
          headers: { "User-Agent": "SprytoLupaFederated/1.0" },
          signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) break;
        const data = await res.json();
        const datasets = data?.result?.results || [];
        if (datasets.length === 0) break;

        const rows = [];
        for (const ds of datasets) {
          const bbox = bboxFromSpatialExtra(ds) || [-180, -85, 180, 85];
          const [minx, miny, maxx, maxy] = bbox;
          const ewkt = `SRID=4326;POLYGON((${minx} ${miny},${maxx} ${miny},${maxx} ${maxy},${minx} ${maxy},${minx} ${miny}))`;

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
        await flushRows(rows);
        portalCount += rows.length;
      } catch {
        break;
      }
    }
    console.log(`  [CKAN] ${portal.name} -> przetworzono ${portalCount} warstw (łącznie: ${totalSaved})`);
  }
}

await harvestErddap();
await harvestCkan();
console.log(`\n=== ZAKOŃCZONO FALĘ 2. Łącznie przetworzono ${totalSaved} warstw (ERDDAP + CKAN). ===`);
