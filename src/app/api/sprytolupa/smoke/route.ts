import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

type RoutedSource = {
  id: string;
  protocol: string;
  endpoint_url: string;
  layer_name: string | null;
  title: string;
  description: string | null;
  country_code: string | null;
  assertive_weight: number;
  synergy_multiplier: number;
  super_sum_score: number;
  matched_sources_count: number;
};

type ClickablePoint = {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: {
    source_id: string;
    source_title: string;
    sources?: string[];
    merged_count?: number;
    protocol: string;
    title: string;
    assertive_weight: number;
    audio_url?: string | null;
    image?: string | null;
    attributes: Record<string, unknown>;
  };
};

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Brak konfiguracji Supabase");
  return createClient(url, key);
}

function toPointCoords(geometry: any): [number, number] | null {
  if (!geometry || !geometry.coordinates) return null;
  if (geometry.type === "Point") {
    const [x, y] = geometry.coordinates;
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  }
  const flat: [number, number][] = [];
  const walk = (arr: any) => {
    if (!Array.isArray(arr)) return;
    if (typeof arr[0] === "number" && typeof arr[1] === "number") {
      flat.push([arr[0], arr[1]]);
    } else {
      for (const item of arr) walk(item);
    }
  };
  walk(geometry.coordinates);
  if (flat.length === 0) return null;
  const sum = flat.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
  return [sum[0] / flat.length, sum[1] / flat.length];
}

function extractTitle(props: Record<string, unknown>, fallback: string): string {
  const keys = ["name", "nazwa", "title", "label", "site_name", "zloze", "id"];
  for (const [k, v] of Object.entries(props)) {
    if (v != null && String(v).trim() && keys.some((ck) => k.toLowerCase().includes(ck))) {
      return String(v).trim().slice(0, 90);
    }
  }
  return fallback;
}

function buildArcgisQueryUrl(endpointUrl: string, layerName: string | null): string {
  const clean = endpointUrl.replace(/\/+$/, "");
  if (/\/\d+$/.test(clean)) return `${clean}/query`;
  return `${clean}/${layerName || "0"}/query`;
}

async function fetchFromSource(
  src: RoutedSource,
  bbox: [number, number, number, number]
): Promise<ClickablePoint[]> {
  const [minx, miny, maxx, maxy] = bbox;
  let url = "";

  if (src.protocol === "ARCGIS_REST") {
    const base = buildArcgisQueryUrl(src.endpoint_url, src.layer_name);
    const params = new URLSearchParams({
      where: "1=1",
      geometry: `${minx},${miny},${maxx},${maxy}`,
      geometryType: "esriGeometryEnvelope",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields: "*",
      outSR: "4326",
      f: "geojson",
      resultRecordCount: "50"
    });
    url = `${base}?${params.toString()}`;
  } else if (src.protocol === "OGC_WFS") {
    const params = new URLSearchParams({
      service: "WFS",
      version: "2.0.0",
      request: "GetFeature",
      typeNames: src.layer_name || "",
      bbox: `${minx},${miny},${maxx},${maxy},EPSG:4326`,
      srsName: "EPSG:4326",
      outputFormat: "application/json",
      count: "50"
    });
    url = `${src.endpoint_url}?${params.toString()}`;
  } else if (src.protocol === "OGC_API") {
    const clean = src.endpoint_url.replace(/\/+$/, "");
    url = `${clean}/collections/${src.layer_name || "items"}/items?bbox=${minx},${miny},${maxx},${maxy}&limit=50&f=json`;
  } else if (src.protocol === "GEOJSON_FILE") {
    url = src.endpoint_url;
  } else {
    return [];
  }

  const res = await fetch(url, {
    signal: AbortSignal.timeout(4500),
    headers: { "User-Agent": "SprytoLupaSmoke/2.0" }
  });
  if (!res.ok) return [];

  const data = await res.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  const points: ClickablePoint[] = [];

  for (const feat of features) {
    const coords = toPointCoords(feat?.geometry);
    if (!coords) continue;
    if (
      src.protocol === "GEOJSON_FILE" &&
      (coords[0] < minx || coords[0] > maxx || coords[1] < miny || coords[1] > maxy)
    ) {
      continue;
    }
    const props = (feat?.properties && typeof feat.properties === "object" ? feat.properties : {}) as Record<string, unknown>;
    points.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: coords },
      properties: {
        source_id: src.id,
        source_title: src.title,
        protocol: src.protocol,
        title: extractTitle(props, src.title),
        assertive_weight: src.assertive_weight,
        attributes: props
      }
    });
    if (points.length >= 50) break;
  }
  return points;
}

// --- ZŁOTE PEREŁKI (LIVE ADAPTERS) ---

async function fetchMacrostrat(bbox: [number, number, number, number]): Promise<ClickablePoint[]> {
  const cx = (bbox[0] + bbox[2]) / 2;
  const cy = (bbox[1] + bbox[3]) / 2;
  const res = await fetch(
    `https://macrostrat.org/api/v2/geologic_units/map?lat=${cy.toFixed(5)}&lng=${cx.toFixed(5)}`,
    { signal: AbortSignal.timeout(3500) }
  );
  if (!res.ok) return [];
  const units = (await res.json())?.success?.data;
  if (!Array.isArray(units) || units.length === 0) return [];
  const u = units[0];
  const name = u.strat_name_long || u.name || "Jednostka geologiczna";
  return [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [cx, cy] },
    properties: {
      source_id: "gem-macrostrat",
      source_title: "Macrostrat (Geologia głęboka)",
      protocol: "GOLDEN_GEM",
      title: `Skały: ${name}`,
      assertive_weight: 0.45,
      attributes: {
        formacja: name,
        wiek_mln_lat: `${u.b_age ?? "?"} – ${u.t_age ?? "?"}`,
        epoka: u.t_int_name || u.b_int_name || null,
        litologia: u.lith || null,
        opis: u.descrip || null
      }
    }
  }];
}

async function fetchAirplanesLive(bbox: [number, number, number, number]): Promise<ClickablePoint[]> {
  const cx = (bbox[0] + bbox[2]) / 2;
  const cy = (bbox[1] + bbox[3]) / 2;
  const dlatKm = ((bbox[3] - bbox[1]) / 2) * 111.32;
  const dlonKm = ((bbox[2] - bbox[0]) / 2) * 111.32 * Math.cos((cy * Math.PI) / 180);
  const radiusNm = Math.min(150, Math.max(10, Math.round(Math.hypot(dlatKm, dlonKm) * 0.54)));

  const res = await fetch(
    `https://api.airplanes.live/v2/point/${cy.toFixed(4)}/${cx.toFixed(4)}/${radiusNm}`,
    { signal: AbortSignal.timeout(3500) }
  );
  if (!res.ok) return [];
  const acs = (await res.json())?.ac;
  if (!Array.isArray(acs)) return [];

  return acs
    .filter((a: any) => Number.isFinite(a?.lat) && Number.isFinite(a?.lon))
    .slice(0, 25)
    .map((a: any) => {
      const callsign = String(a.flight || a.r || a.hex || "Lot").trim();
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [Number(a.lon), Number(a.lat)] },
        properties: {
          source_id: "gem-airplanes",
          source_title: "Airplanes.live (Radar ADS-B)",
          protocol: "GOLDEN_GEM",
          title: `Lot: ${callsign}${a.t ? ` (${a.t})` : ""}`,
          assertive_weight: 0.4,
          attributes: {
            znak_wywoławczy: callsign,
            typ: a.t || null,
            rejestracja: a.r || null,
            wysokość_ft: a.alt_baro ?? null,
            prędkość_kt: a.gs ?? null
          }
        }
      };
    });
}

async function fetchXenoCanto(bbox: [number, number, number, number]): Promise<ClickablePoint[]> {
  const [minx, miny, maxx, maxy] = bbox;
  const q = encodeURIComponent(`box:${miny.toFixed(3)},${minx.toFixed(3)},${maxy.toFixed(3)},${maxx.toFixed(3)}`);
  const res = await fetch(`https://xeno-canto.org/api/2/recordings?query=${q}`, {
    signal: AbortSignal.timeout(3500)
  });
  if (!res.ok) return [];
  const recs = (await res.json())?.recordings;
  if (!Array.isArray(recs)) return [];

  return recs
    .filter((r: any) => r?.lat && r?.lng)
    .slice(0, 15)
    .map((r: any) => {
      let audio = typeof r.file === "string" ? r.file : null;
      if (audio && audio.startsWith("//")) audio = `https:${audio}`;
      const species = `${r.en || "Ptak"} (${r.gen || ""} ${r.sp || ""})`.trim();
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [Number(r.lng), Number(r.lat)] },
        properties: {
          source_id: "gem-xenocanto",
          source_title: "Xeno-Canto (Dźwięki natury)",
          protocol: "GOLDEN_GEM",
          title: `Dźwięk: ${species}`,
          assertive_weight: 0.35,
          audio_url: audio,
          attributes: {
            gatunek: species,
            typ: r.type || null,
            autor: r.rec || null,
            data: r.date || null
          }
        }
      };
    });
}

async function fetchOpenMeteo(bbox: [number, number, number, number]): Promise<ClickablePoint[]> {
  const cx = (bbox[0] + bbox[2]) / 2;
  const cy = (bbox[1] + bbox[3]) / 2;
  const res = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${cy.toFixed(4)}&longitude=${cx.toFixed(4)}&current=temperature_2m,wind_speed_10m,shortwave_radiation`,
    { signal: AbortSignal.timeout(3000) }
  );
  if (!res.ok) return [];
  const cur = (await res.json())?.current;
  if (!cur) return [];
  return [{
    type: "Feature",
    geometry: { type: "Point", coordinates: [cx, cy] },
    properties: {
      source_id: "gem-openmeteo",
      source_title: "Open-Meteo (Mikroklimat & PV)",
      protocol: "GOLDEN_GEM",
      title: `Pogoda: ${cur.temperature_2m}°C, wiatr ${cur.wind_speed_10m} km/h`,
      assertive_weight: 0.3,
      attributes: {
        temperatura_C: cur.temperature_2m,
        wiatr_kmh: cur.wind_speed_10m,
        promieniowanie_Wm2: cur.shortwave_radiation
      }
    }
  }];
}

// --- SPATIAL ENTITY RESOLUTION (25 m) ---

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function resolveSpatialEntities(points: ClickablePoint[], radiusMeters = 25): ClickablePoint[] {
  if (points.length <= 1) return points;
  const used = new Set<number>();
  const merged: ClickablePoint[] = [];

  for (let i = 0; i < points.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const base = points[i];
    const [bLon, bLat] = base.geometry.coordinates;
    const group: ClickablePoint[] = [base];

    for (let j = i + 1; j < points.length; j++) {
      if (used.has(j)) continue;
      const cand = points[j];
      const [cLon, cLat] = cand.geometry.coordinates;
      if (Math.abs(bLon - cLon) > 0.0005 || Math.abs(bLat - cLat) > 0.0005) continue;
      if (haversineMeters(bLat, bLon, cLat, cLon) <= radiusMeters) {
        group.push(cand);
        used.add(j);
      }
    }

    if (group.length === 1) {
      merged.push({
        ...base,
        properties: { ...base.properties, sources: [base.properties.source_title], merged_count: 1 }
      });
      continue;
    }

    const sources: string[] = [];
    const attrs: Record<string, unknown> = {};
    let audioUrl: string | null = null;
    let imageUrl: string | null = null;
    let maxWeight = 0;

    for (const item of group) {
      const sTitle = item.properties.source_title;
      if (!sources.includes(sTitle)) sources.push(sTitle);
      if (!audioUrl && item.properties.audio_url) audioUrl = item.properties.audio_url;
      if (!imageUrl && item.properties.image) imageUrl = item.properties.image;
      if (item.properties.assertive_weight > maxWeight) maxWeight = item.properties.assertive_weight;
      for (const [k, v] of Object.entries(item.properties.attributes || {})) {
        if (v != null && v !== "") attrs[`[${sTitle}] ${k}`] = v;
      }
    }

    const avgLon = group.reduce((s, p) => s + p.geometry.coordinates[0], 0) / group.length;
    const avgLat = group.reduce((s, p) => s + p.geometry.coordinates[1], 0) / group.length;

    merged.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [avgLon, avgLat] },
      properties: {
        source_id: base.properties.source_id,
        source_title: sources.length > 1 ? `${sources[0]} (+${sources.length - 1})` : sources[0],
        sources,
        merged_count: group.length,
        protocol: base.properties.protocol,
        title: base.properties.title,
        assertive_weight: Number((maxWeight * (1 + 0.2 * Math.log(1 + sources.length))).toFixed(4)),
        audio_url: audioUrl,
        image: imageUrl,
        attributes: attrs
      }
    });
  }
  return merged;
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const bbox = body?.bbox as [number, number, number, number] | undefined;
    const query = typeof body?.query === "string" ? body.query.trim() : null;
    const minScore = typeof body?.minScore === "number" ? body.minScore : 0.12;
    const includeGems = body?.includeGems !== false;

    if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some((n) => typeof n !== "number")) {
      return NextResponse.json({ error: "Wymagany bbox: [minx, miny, maxx, maxy]" }, { status: 400 });
    }

    const supabase = getSupabase();
    const { data: sources, error } = await supabase.rpc("route_quantum_smoke", {
      p_minx: bbox[0],
      p_miny: bbox[1],
      p_maxx: bbox[2],
      p_maxy: bbox[3],
      p_query: query || null,
      p_min_assertive_score: minScore,
      p_max_sources: 12
    });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const routed = (sources ?? []) as RoutedSource[];
    const dbTasks = routed.map((src) => fetchFromSource(src, bbox));
    const gemTasks = includeGems
      ? [
          fetchMacrostrat(bbox),
          fetchAirplanesLive(bbox),
          fetchXenoCanto(bbox),
          fetchOpenMeteo(bbox)
        ]
      : [];

    const [dbSettled, gemSettled] = await Promise.all([
      Promise.allSettled(dbTasks),
      Promise.allSettled(gemTasks)
    ]);

    const rawPoints: ClickablePoint[] = [];
    const respondingSources = new Set<string>();
    let liveWeightSum = 0;

    dbSettled.forEach((res, idx) => {
      if (res.status === "fulfilled" && res.value.length > 0) {
        const src = routed[idx];
        respondingSources.add(src.id);
        liveWeightSum += src.assertive_weight * Math.min(res.value.length, 10) * 0.25;
        rawPoints.push(...res.value);
      }
    });

    gemSettled.forEach((res) => {
      if (res.status === "fulfilled" && res.value.length > 0) {
        const first = res.value[0];
        respondingSources.add(first.properties.source_id);
        liveWeightSum += first.properties.assertive_weight * Math.min(res.value.length, 5) * 0.3;
        rawPoints.push(...res.value);
      }
    });

    const cleanPoints = resolveSpatialEntities(rawPoints, 25);
    const liveSynergy = Number((1 + 0.35 * Math.log(1 + respondingSources.size)).toFixed(3));
    const liveSuperSum = Number((liveWeightSum * liveSynergy).toFixed(3));

    return NextResponse.json({
      query,
      routed_sources_count: routed.length,
      responding_sources_count: respondingSources.size,
      raw_points_count: rawPoints.length,
      resolved_points_count: cleanPoints.length,
      live_synergy_multiplier: liveSynergy,
      live_super_sum: liveSuperSum,
      sources: routed.map((s) => ({
        id: s.id,
        title: s.title,
        protocol: s.protocol,
        assertive_weight: s.assertive_weight,
        responded: respondingSources.has(s.id)
      })),
      data: {
        type: "FeatureCollection",
        features: cleanPoints.slice(0, 300)
      }
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Błąd Dymu Kwantowego" }, { status: 500 });
  }
}
