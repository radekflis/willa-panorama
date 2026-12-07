import { NextResponse } from 'next/server';

const MINERAL_SYNONYMS: Record<string, string[]> = {
  glina: ['glin', 'ił', 'ilast', 'ceram', 'kaolin', 'bentonit', 'haloizyt', 'surowce ilaste'],
  gliny: ['glin', 'ił', 'ilast', 'ceram', 'kaolin', 'bentonit', 'haloizyt', 'surowce ilaste'],
  il: ['ił', 'ilast', 'glin', 'ceram'],
  'ił': ['ił', 'ilast', 'glin', 'ceram'],
  kaolin: ['kaolin', 'glin', 'ilast'],
  haloizyt: ['haloizyt', 'glin', 'ilast'],
  zelazo: ['żelaz', 'zelaz', 'rudy żelaza', 'magnetyt', 'hematyt'],
  'żelazo': ['żelaz', 'zelaz', 'rudy żelaza', 'magnetyt', 'hematyt'],
  miedz: ['miedź', 'miedz', 'rudy miedzi'],
  'miedź': ['miedź', 'miedz', 'rudy miedzi'],
  zloto: ['złot', 'zlot'],
  'złoto': ['złot', 'zlot'],
  piasek: ['piask', 'kruszyw', 'żwir'],
  zwir: ['żwir', 'zwir', 'kruszyw', 'piask'],
  'żwir': ['żwir', 'zwir', 'kruszyw', 'piask'],
  bazalt: ['bazalt', 'kamieni'],
  granit: ['granit', 'kamieni'],
  wapien: ['wapie', 'dolomit'],
  'wapień': ['wapie', 'dolomit'],
  wegiel: ['węgiel', 'wegiel', 'brunatn', 'kamienn'],
  'węgiel': ['węgiel', 'wegiel', 'brunatn', 'kamienn']
};

const GENERAL_GEO = ['złoże', 'zloze', 'złoża', 'zloza', 'kopalnia', 'kopalnie', 'surowce', 'geologia', 'minerały', 'mineraly'];
const STOP_WORDS = new Set(['czerwona', 'czerwone', 'biała', 'biala', 'czarna', 'gdzie', 'jest', 'w', 'na', 'koło', 'okolice']);

function splitIntent(raw: string) {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  const mineralTokens: string[] = [];
  const locationTokens: string[] = [];
  let isGeoIntent = false;

  for (const t of tokens) {
    const low = t.toLowerCase();
    if (MINERAL_SYNONYMS[low]) {
      mineralTokens.push(low);
      isGeoIntent = true;
    } else if (GENERAL_GEO.some((g) => low.includes(g))) {
      isGeoIntent = true;
    } else if (!STOP_WORDS.has(low)) {
      locationTokens.push(t);
    }
  }

  return {
    locationQuery: locationTokens.join(' ').trim() || tokens[0] || '',
    mineralTokens,
    isGeoIntent
  };
}

async function geocodeLocation(loc: string) {
  if (!loc) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(loc)}`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'SprytoLupa-Zderzacz/1.1' },
        signal: AbortSignal.timeout(8000)
      }
    );
    if (!res.ok) return null;
    const items = await res.json();
    const hit = items?.[0];
    if (!hit) return null;

    const lat = Number(hit.lat);
    const lon = Number(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const bb = Array.isArray(hit.boundingbox) ? hit.boundingbox.map(Number) : null;
    const maxSpan = bb && bb.length === 4
      ? Math.max(Math.abs(bb[1] - bb[0]), Math.abs(bb[3] - bb[2]), 0.015)
      : 0.04;

    let zoom = 13.0;
    if (maxSpan > 5) zoom = 5.6;
    else if (maxSpan > 1.2) zoom = 7.5;
    else if (maxSpan > 0.25) zoom = 10.5;
    else if (maxSpan > 0.08) zoom = 12.0;

    return {
      lon,
      lat,
      zoom,
      label: String(hit.display_name || loc).split(',')[0],
      inPoland: lon >= 14.0 && lon <= 24.2 && lat >= 49.0 && lat <= 55.0
    };
  } catch {
    return null;
  }
}

interface DepositHit {
  id: string;
  name: string;
  mineral: string;
  status: string;
  source: string;
  lon: number;
  lat: number;
  polygon: [number, number][] | null;
  attributes: Record<string, string>;
}

async function queryMidasPoland(lon: number, lat: number, mineralTokens: string[]) {
  const span = 0.14;
  const extent = `${lon - span},${lat - span},${lon + span},${lat + span}`;
  const url =
    `https://cbdgmapa.pgi.gov.pl/arcgis/rest/services/midas/MapServer/identify` +
    `?f=json&geometry=${encodeURIComponent(extent)}` +
    `&geometryType=esriGeometryEnvelope&sr=4326` +
    `&layers=all:0,1,2,3&tolerance=8` +
    `&mapExtent=${encodeURIComponent(extent)}&imageDisplay=600,600,96&returnGeometry=true`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SprytoLupa-Zderzacz/1.1' },
      signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) return { hits: [] as DepositHit[], totalNearby: 0 };
    const json = await res.json();
    const results = Array.isArray(json?.results) ? json.results : [];

    const allHits: DepositHit[] = [];
    const seen = new Set<string>();

    for (const r of results.slice(0, 40)) {
      const rawAttrs = (r.attributes || {}) as Record<string, unknown>;
      const cleanAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawAttrs)) {
        if (v == null) continue;
        const s = String(v).trim();
        if (!s || s === 'Null' || s === 'null' || /^(objectid|shape|fid|globalid)/i.test(k)) continue;
        cleanAttrs[k] = s;
      }

      const name =
        cleanAttrs.NAZWA_ZLOZA || cleanAttrs.NAZWA || cleanAttrs.Nazwa ||
        cleanAttrs['Nazwa złoża'] || String(r.value || 'Złoże MIDAS');
      const mineral =
        cleanAttrs.KOPALINA || cleanAttrs.KOPALINA_GLOWNA || cleanAttrs.Kopalina ||
        cleanAttrs['Kopalina główna'] || cleanAttrs.SUROWIEC || String(r.layerName || 'Kopalina');
      const status =
        cleanAttrs.STAN_ZAGOSP || cleanAttrs.STAN_ZAGOSPODAROWANIA || cleanAttrs.Stan ||
        cleanAttrs['Stan zagospodarowania'] || 'Rejestr PIG-PIB MIDAS';

      const key = `${name}|${mineral}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let ptLon = lon;
      let ptLat = lat;
      let polygon: [number, number][] | null = null;

      if (Array.isArray(r.geometry?.rings?.[0]) && r.geometry.rings[0].length >= 3) {
        const ring = r.geometry.rings[0] as [number, number][];
        polygon = ring.map((p) => [Number(p[0]), Number(p[1])]);
        ptLon = polygon.reduce((s, p) => s + p[0], 0) / polygon.length;
        ptLat = polygon.reduce((s, p) => s + p[1], 0) / polygon.length;
      } else if (r.geometry?.x && r.geometry?.y) {
        ptLon = Number(r.geometry.x);
        ptLat = Number(r.geometry.y);
      }

      if (!Number.isFinite(ptLon) || !Number.isFinite(ptLat)) {
        ptLon = lon;
        ptLat = lat;
      }

      allHits.push({
        id: `midas-${allHits.length}-${name}`,
        name,
        mineral,
        status,
        source: 'PIG-PIB MIDAS (Polska)',
        lon: ptLon,
        lat: ptLat,
        polygon,
        attributes: cleanAttrs
      });
    }

    if (mineralTokens.length === 0) {
      return { hits: allHits.slice(0, 15), totalNearby: allHits.length };
    }

    const patterns = mineralTokens.flatMap((t) => MINERAL_SYNONYMS[t] || [t]);
    const filtered = allHits.filter((h) => {
      const hay = `${h.name} ${h.mineral} ${Object.values(h.attributes).join(' ')}`.toLowerCase();
      return patterns.some((p) => hay.includes(p));
    });

    return { hits: filtered.slice(0, 15), totalNearby: allHits.length };
  } catch {
    return { hits: [] as DepositHit[], totalNearby: 0 };
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const rawQuery = String(body?.query || '').trim();
    if (!rawQuery) {
      return NextResponse.json({ error: 'Puste zapytanie' }, { status: 400 });
    }

    const { locationQuery, mineralTokens, isGeoIntent } = splitIntent(rawQuery);
    const target = await geocodeLocation(locationQuery);

    let deposits: DepositHit[] = [];
    let totalNearby = 0;
    let matchNote: string | null = null;

    if (target?.inPoland && isGeoIntent) {
      const midas = await queryMidasPoland(target.lon, target.lat, mineralTokens);
      deposits = midas.hits;
      totalNearby = midas.totalNearby;
      if (deposits.length === 0 && mineralTokens.length > 0) {
        matchNote = `Brak złóż pasujących do "${mineralTokens.join(', ')}" w promieniu ~15 km (w okolicy jest ${totalNearby} innych złóż).`;
      }
    }

    const rubyKeywords = Array.from(
      new Set(deposits.map((d) => d.name).filter((v) => v && v.length >= 2))
    ).slice(0, 6);

    return NextResponse.json({
      query: rawQuery,
      isGeoIntent,
      mineralTokens,
      matchNote,
      target,
      kameleonMode: target?.inPoland
        ? isGeoIntent ? 'Geoportal HD + PIG-PIB MIDAS + WebGPU' : 'Geoportal HD + WebGPU'
        : 'Satelita Globalny + WebGPU',
      deposits,
      rubyKeywords
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Błąd Zderzacza' },
      { status: 500 }
    );
  }
}
