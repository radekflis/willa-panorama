import fs from "node:fs";

const [filePath, layerSlug] = process.argv.slice(2);
if (!filePath || !layerSlug) {
  console.error("Użycie: node scripts/import-geojson-postgis.mjs <plik.geojson> <layer_slug>");
  process.exit(1);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) {
  console.error("Brak NEXT_PUBLIC_SUPABASE_URL lub SUPABASE_SERVICE_ROLE_KEY w środowisku.");
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
const features = (raw.features ?? []).filter((f) => f && f.geometry);
console.log(`Znaleziono ${features.length} obiektów dla warstwy "${layerSlug}".`);

const BATCH_SIZE = 200;
for (let i = 0; i < features.length; i += BATCH_SIZE) {
  const batch = features.slice(i, i + BATCH_SIZE).map((f) => ({
    layer_slug: layerSlug,
    properties: f.properties ?? {},
    geom: f.geometry
  }));

  const res = await fetch(`${supabaseUrl}/rest/v1/sprytolupa_features`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Prefer: "return=minimal"
    },
    body: JSON.stringify(batch)
  });

  if (!res.ok) {
    console.error(`Błąd w paczce ${i}:`, await res.text());
    process.exit(1);
  }
  console.log(`Wgrano ${Math.min(i + BATCH_SIZE, features.length)} / ${features.length}`);
}
console.log("Import zakończony sukcesem.");
