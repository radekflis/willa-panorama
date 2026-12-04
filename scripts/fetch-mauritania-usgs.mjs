import fs from "node:fs";

const BBOX = "-17.2,14.7,-4.8,27.3";
const LAYERS = ["mrds-high", "mrds-low"];
const seen = new Set();
const features = [];

const getTag = (block, name) => {
  const m = block.match(new RegExp(`<[^:>]*:?${name}[^>]*>([^<]+)</`, "i"));
  return m ? m[1].trim() : null;
};

for (const layer of LAYERS) {
  const url =
    `https://mrdata.usgs.gov/services/mrds?service=WFS&version=1.0.0` +
    `&request=GetFeature&typeName=${layer}&srsName=EPSG:4326&bbox=${BBOX}`;

  console.log(`Pobieram warstwę ${layer} (GML)...`);
  const res = await fetch(url);
  const xml = await res.text();

  const members = xml.match(/<gml:featureMember>[\s\S]*?<\/gml:featureMember>/g) ?? [];
  console.log(`  Znaleziono ${members.length} rekordów w ${layer}`);

  if (members.length === 0 && xml.includes("ServiceException")) {
    console.error("  Błąd serwera:", xml.slice(0, 400));
    continue;
  }

  for (const block of members) {
    const coordsRaw = getTag(block, "coordinates") || getTag(block, "pos");
    if (!coordsRaw) continue;

    const parts = coordsRaw.split(/[,\s]+/).map(Number).filter((n) => !Number.isNaN(n));
    if (parts.length < 2) continue;
    const [lng, lat] = parts;

    const depId = getTag(block, "dep_id");
    const siteName = getTag(block, "site_name") || depId || "USGS MRDS Site";
    const id = depId || `${siteName}-${lng.toFixed(4)}-${lat.toFixed(4)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, lat] },
      properties: {
        name: siteName,
        commodity: getTag(block, "commod1") || getTag(block, "commod2") || getTag(block, "commodity"),
        dev_stat: getTag(block, "dev_stat"),
        dep_id: depId,
        mrds_tier: layer,
        country: "Mauritania"
      }
    });
  }
}

fs.writeFileSync(
  "data/mauritania_mrds.geojson",
  JSON.stringify({ type: "FeatureCollection", features }, null, 2)
);
console.log(`Zapisano łącznie ${features.length} unikalnych obiektów do data/mauritania_mrds.geojson`);
