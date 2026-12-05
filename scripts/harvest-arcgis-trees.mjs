import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const MAX_SERVERS = Number(process.argv[2] || 400);
const CONCURRENCY = 12;

const SEED_SERVERS = [
  "https://cbdgmapa.pgi.gov.pl/arcgis/rest/services",
  "https://mapy.isok.gov.pl/arcgis/rest/services",
  "https://services.ga.gov.au/gis/rest/services",
  "https://mrdata.usgs.gov/arcgis/rest/services",
  "https://mapservices.nps.gov/arcgis/rest/services",
  "https://gis.eea.europa.eu/arcgis/rest/services"
];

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

  xmin = Math.max(-180, Math.min(180, xmin));
  xmax = Math.max(-180, Math.min(180, xmax));
  ymin = Math.max(-90, Math.min(90, ymin));
  ymax = Math.max(-90, Math.min(90, ymax));
  if (xmin >= xmax || ymin >= ymax) return null;
  return [xmin, ymin, xmax, ymax];
}

async function getPjson(url) {
  try {
    const sep = url.includes("?") ? "&" : "?";
    const res = await fetch(`${url}${sep}f=pjson`, {
      headers: { "User-Agent": "SprytoLupaDeepCrawler/1.0" },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) {
      console.error(`[Tree] ${url}: HTTP ${res.status}`);
      return null;
    }
    const data = await res.json();
    if (!data || data.error) {
      console.error(`[Tree] ${url}: nieprawidłowa odpowiedź ArcGIS`, data?.error);
      return null;
    }
    return data;
  } catch (error) {
    console.error(`[Tree] ${url}: błąd pobierania`, error);
    return null;
  }
}

async function extractRootServersFromDb() {
  const roots = new Set(SEED_SERVERS);
  let from = 0;
  const step = 1000;
  while (roots.size < MAX_SERVERS && from < 60000) {
    const { data, error } = await supabase
      .from("spatial_sources")
      .select("endpoint_url")
      .eq("protocol", "ARCGIS_REST")
      .range(from, from + step - 1);
    if (error) throw new Error("Nie udało się pobrać serwerów ArcGIS z bazy", { cause: error });
    if (!data || data.length === 0) break;
    for (const row of data) {
      const m = String(row.endpoint_url || "").match(/^(https?:\/\/[^?#]+?\/rest\/services)/i);
      if (m) roots.add(m[1].replace(/\/+$/, ""));
      if (roots.size >= MAX_SERVERS) break;
    }
    from += step;
  }
  return Array.from(roots);
}

let totalSaved = 0;

async function flushRows(rows) {
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { data, error } = await supabase
      .from("spatial_sources")
      .upsert(chunk, { onConflict: "endpoint_url,layer_name", ignoreDuplicates: true })
      .select("endpoint_url");
    if (error) throw new Error("Nie udało się zapisać warstw ArcGIS", { cause: error });
    totalSaved += data.length;
  }
}

async function crawlServer(rootUrl) {
  const rows = [];
  const foldersQueue = [""];
  const visitedFolders = new Set();

  while (foldersQueue.length > 0 && visitedFolders.size < 40) {
    const folder = foldersQueue.shift();
    if (visitedFolders.has(folder)) continue;
    visitedFolders.add(folder);

    const folderUrl = folder ? `${rootUrl}/${folder}` : rootUrl;
    const meta = await getPjson(folderUrl);
    if (!meta) continue;

    for (const sf of meta.folders || []) {
      const next = folder ? `${folder}/${sf}` : sf;
      if (!visitedFolders.has(next)) foldersQueue.push(next);
    }

    const services = (meta.services || [])
      .filter((s) => s.type === "FeatureServer" || s.type === "MapServer")
      .slice(0, 60);

    for (const svc of services) {
      const svcUrl = `${rootUrl}/${svc.name}/${svc.type}`;
      const svcMeta = await getPjson(svcUrl);
      if (!svcMeta) continue;
      if (svc.type === "MapServer" && !String(svcMeta.capabilities || "").includes("Query")) continue;

      const svcExtent = normalizeExtent(svcMeta.fullExtent || svcMeta.initialExtent);
      const layers = (svcMeta.layers || []).filter((l) => !l.subLayerIds).slice(0, 25);

      for (const lyr of layers) {
        if (!svcExtent) continue;
        const [minx, miny, maxx, maxy] = svcExtent;
        const ewkt = `SRID=4326;POLYGON((${minx} ${miny},${maxx} ${miny},${maxx} ${maxy},${minx} ${maxy},${minx} ${miny}))`;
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

      if (rows.length >= 200) {
        await flushRows(rows.splice(0, rows.length));
      }
    }
  }

  await flushRows(rows);
  console.log(`[Tree] ${rootUrl} -> gotowe (łącznie zapisano: ${totalSaved})`);
}

const servers = await extractRootServersFromDb();
console.log(`Wyciągnięto ${servers.length} unikalnych serwerów ArcGIS do głębokiego skanowania.`);

let idx = 0;
const workers = Array.from({ length: CONCURRENCY }, async () => {
  while (idx < servers.length) {
    const myServer = servers[idx++];
    await crawlServer(myServer);
  }
});

await Promise.all(workers);
console.log(`=== ZAKOŃCZONO FALA 1. Łącznie zapisano ${totalSaved} nowych warstw z drzew ArcGIS. ===`);
