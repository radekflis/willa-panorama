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
    protocol: string;
    title: string;
    assertive_weight: number;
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
  } else {
    return [];
  }

  const res = await fetch(url, {
    signal: AbortSignal.timeout(4500),
    headers: { "User-Agent": "SprytoLupaSmoke/1.0" }
  });
  if (!res.ok) return [];

  const data = await res.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  const points: ClickablePoint[] = [];

  for (const feat of features) {
    const coords = toPointCoords(feat?.geometry);
    if (!coords) continue;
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
  }
  return points;
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const bbox = body?.bbox as [number, number, number, number] | undefined;
    const query = typeof body?.query === "string" ? body.query.trim() : null;
    const minScore = typeof body?.minScore === "number" ? body.minScore : 0.12;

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
    const settled = await Promise.allSettled(
      routed.map((src) => fetchFromSource(src, bbox))
    );

    const allPoints: ClickablePoint[] = [];
    const respondingSources = new Set<string>();
    let liveWeightSum = 0;

    settled.forEach((res, idx) => {
      if (res.status === "fulfilled" && res.value.length > 0) {
        const src = routed[idx];
        respondingSources.add(src.id);
        liveWeightSum += src.assertive_weight * Math.min(res.value.length, 10) * 0.25;
        allPoints.push(...res.value);
      }
    });

    const liveSynergy = Number((1 + 0.35 * Math.log(1 + respondingSources.size)).toFixed(3));
    const liveSuperSum = Number((liveWeightSum * liveSynergy).toFixed(3));

    return NextResponse.json({
      query,
      routed_sources_count: routed.length,
      responding_sources_count: respondingSources.size,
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
        features: allPoints.slice(0, 300)
      }
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Błąd Dymu Kwantowego" }, { status: 500 });
  }
}
