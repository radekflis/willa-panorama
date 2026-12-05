import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const PAGES_PER_TOPIC = Number(process.argv[2] || 25); // 25 stron = do 2500 warstw na temat

const TOPICS = [
  "geology", "mining", "mineral", "energy", "solar", "wind", "power",
  "water", "hydrology", "flood", "parcel", "cadastre", "zoning",
  "forest", "soil", "climate", "earthquake", "volcano", "wetland",
  "transport", "railway", "pipeline", "heritage", "biodiversity",
  "agriculture", "population", "europe", "poland", "africa", "australia"
];

function extractBbox(item) {
  const props = item.properties ?? {};
  if (Array.isArray(item.bbox) && item.bbox.length >= 4) {
    return item.bbox.slice(0, 4).map(Number);
  }
  const ext = props.extent?.coordinates;
  if (Array.isArray(ext) && ext.length >= 2 && Array.isArray(ext[0]) && Array.isArray(ext[1])) {
    return [Number(ext[0][0]), Number(ext[0][1]), Number(ext[1][0]), Number(ext[1][1])];
  }
  const ring = item.geometry?.type === "Polygon" ? item.geometry.coordinates?.[0] : null;
  if (Array.isArray(ring) && ring.length >= 3) {
    const xs = ring.map((p) => Number(p[0]));
    const ys = ring.map((p) => Number(p[1]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return null;
}

let grandTotalProcessed = 0;

for (const topic of TOPICS) {
  let nextUrl =
    `https://hub.arcgis.com/api/search/v1/collections/dataset/items?limit=100&filter=type%3D'Feature%20Service'&q=${encodeURIComponent(topic)}`;
  let topicSaved = 0;

  console.log(`\n=== Temat: "${topic}" (max ${PAGES_PER_TOPIC} stron) ===`);

  for (let page = 1; page <= PAGES_PER_TOPIC && nextUrl; page++) {
    try {
      const res = await fetch(nextUrl, {
        headers: { "User-Agent": "SprytoLupaHarvester/2.0" },
        signal: AbortSignal.timeout(15000)
      });

      if (res.status === 429) {
        console.log(`  [429] Pauza 5s przy temacie "${topic}"...`);
        await new Promise((r) => setTimeout(r, 5000));
        page--;
        continue;
      }
      if (!res.ok) {
        console.error(`  Błąd HTTP ${res.status} (strona ${page}), przechodzę do kolejnego tematu.`);
        break;
      }

      const data = await res.json();
      const items = data.features ?? [];
      if (items.length === 0) break;

      const rows = [];
      for (const item of items) {
        const props = item.properties ?? {};
        const url = props.url;
        if (!url || (!url.includes("FeatureServer") && !url.includes("MapServer"))) continue;

        const bbox = extractBbox(item);
        if (!bbox) continue;

        const [minx, miny, maxx, maxy] = bbox;
        if (
          [minx, miny, maxx, maxy].some((n) => Number.isNaN(n)) ||
          minx < -180 || maxx > 180 || miny < -90 || maxy > 90 ||
          minx >= maxx || miny >= maxy
        ) {
          continue;
        }

        const ewkt = `SRID=4326;POLYGON((${minx} ${miny},${maxx} ${miny},${maxx} ${maxy},${minx} ${maxy},${minx} ${miny}))`;

        rows.push({
          protocol: "ARCGIS_REST",
          endpoint_url: url,
          layer_name: "0",
          title: String(props.title || props.name || "Untitled Layer").slice(0, 220),
          description: String(props.description || "").replace(/<[^>]+>/g, " ").slice(0, 600),
          country_code: String(props.region || "GLB").slice(0, 16),
          bbox: ewkt,
          is_active: true
        });
      }

      if (rows.length > 0) {
        const { error } = await supabase
          .from("spatial_sources")
          .upsert(rows, { onConflict: "endpoint_url,layer_name", ignoreDuplicates: true });

        if (error) {
          console.error(`  Błąd Supabase (strona ${page}):`, error.message);
        } else {
          topicSaved += rows.length;
          grandTotalProcessed += rows.length;
        }
      }

      if (page % 5 === 0) {
        console.log(`  [${topic}] Strona ${page}/${PAGES_PER_TOPIC} | przetworzono: ${topicSaved} (łącznie: ${grandTotalProcessed})`);
      }

      const nextLink = (data.links ?? []).find((l) => l.rel === "next");
      nextUrl = nextLink?.href || null;
    } catch (err) {
      console.error(`  Wyjątek (${topic}, strona ${page}):`, err?.message || err);
      break;
    }
  }
  console.log(`  Koniec tematu "${topic}": wysłano ${topicSaved} warstw.`);
}

console.log(`\n=== ZAKOŃCZONO. Łącznie przetworzono ${grandTotalProcessed} rekordów. ===`);
