import { NextResponse } from 'next/server';

const GEO_KEYWORDS = [
  'glina', 'gliny', 'ił', 'il', 'ilast', 'kaolin', 'haloizyt', 'piasek', 'żwir', 'zwir',
  'kruszyw', 'bazalt', 'granit', 'wapień', 'wapien', 'miedź', 'miedz', 'żelazo', 'zelazo',
  'złoto', 'zloto', 'lit', 'węgiel', 'wegiel', 'złoże', 'zloze', 'złoża', 'zloza',
  'kopalnia', 'kopalnie', 'surowc', 'minerał', 'mineral', 'geologia', 'skały', 'skaly',
  'clay', 'copper', 'iron', 'gold', 'mining', 'mineral', 'geology'
];

const STOP_WORDS = new Set([
  'czerwona', 'czerwone', 'biała', 'biala', 'czarna', 'gdzie', 'jest', 'są', 'sa',
  'w', 'we', 'na', 'pod', 'nad', 'koło', 'kolo', 'blisko', 'okolic', 'okolice'
]);

function splitIntent(raw: string) {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  const intentTokens: string[] = [];
  const locationTokens: string[] = [];

  for (const t of tokens) {
    const low = t.toLowerCase();
    const isGeo = GEO_KEYWORDS.some((k) => low.includes(k));
    if (isGeo) {
      intentTokens.push(low);
    } else if (!STOP_WORDS.has(low)) {
      locationTokens.push(t);
    }
  }

  return {
    locationQuery: locationTokens.join(' ').trim() || tokens[0] || '',
    intentTokens,
    isGeoIntent: intentTokens.length > 0
  };
}

async function geocodeLocation(loc: string) {
  if (!loc) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(loc)}`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'SprytoLupa-Zderzacz/1.0'
        },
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
    const latSpan = bb && bb.length === 4 ? Math.abs(bb[1] - bb[0]) : 0.04;
    const lonSpan = bb && bb.length === 4 ? Math.abs(bb[3] - bb[2]) : 0.04;
    const maxSpan = Math.max(latSpan, lonSpan, 0.015);

    // Inteligentny zoom: wieś ~13.2, miasto ~11, kraj ~5.8
    let zoom = 13.2;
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
  attributes: Record<string, unknown>;
}

async function queryMidasPoland(lon: number, lat: number): Promise<DepositHit[]> {
  const span = 0.14; // ~15 km wokół celu (np. Borzygniew + okolice)
  const extent = `${lon - span},${lat - span},${lon + span},${lat + span}`;
  const url =
    `https://cbdgmapa.pgi.gov.pl/arcgis/rest/services/midas/MapServer/identify` +
    `?f=json&geometry=${encodeURIComponent(extent)}` +
    `&geometryType=esriGeometryEnvelope&sr=4326` +
    `&layers=all:0,1,2,3&tolerance=8` +
    `&mapExtent=${encodeURIComponent(extent)}&imageDisplay=600,600,96&returnGeometry=true`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SprytoLupa-Zderzacz/1.0' },
      signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) return [];
    const json = await res.json();
    const results = Array.isArray(json?.results) ? json.results : [];

    const hits: DepositHit[] = [];
    const seen = new Set<string>();

    for (const r of results.slice(0, 25)) {
      const a = (r.attributes || {}) as Record<string, unknown>;
      const name = String(
        a.NAZWA_ZLOZA || a.NAZWA || a.Nazwa || r.value || 'Złoże MIDAS'
      ).trim();
      const mineral = String(
        a.KOPALINA || a.KOPALINA_GLOWNA || a.Kopalina || a.SUROWIEC || r.layerName || 'Kopalina'
      ).trim();
      const status = String(
        a.STAN_ZAGOSP || a.STAN_ZAGOSPODAROWANIA || a.Stan || 'Zarejestrowane (PIG-PIB)'
      ).trim();

      const key = `${name}|${mineral}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let ptLon = lon;
      let ptLat = lat;
      if (r.geometry?.x && r.geometry?.y) {
        ptLon = Number(r.geometry.x);
        ptLat = Number(r.geometry.y);
      } else if (Array.isArray(r.geometry?.rings?.[0]?.[0])) {
        const ring = r.geometry.rings[0] as [number, number][];
        ptLon = ring.reduce((s, p) => s + p[0], 0) / ring.length;
        ptLat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
      }

      if (!Number.isFinite(ptLon) || !Number.isFinite(ptLat)) {
        ptLon = lon;
        ptLat = lat;
      }

      hits.push({
        id: `midas-${hits.length}-${name}`,
        name,
        mineral,
        status,
        source: 'PIG-PIB MIDAS (Polska)',
        lon: ptLon,
        lat: ptLat,
        attributes: a
      });
    }
    return hits;
  } catch {
    return [];
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const rawQuery = String(body?.query || '').trim();
    if (!rawQuery) {
      return NextResponse.json({ error: 'Puste zapytanie' }, { status: 400 });
    }

    const { locationQuery, intentTokens, isGeoIntent } = splitIntent(rawQuery);
    const target = await geocodeLocation(locationQuery);

    let deposits: DepositHit[] = [];
    if (target?.inPoland && isGeoIntent) {
      deposits = await queryMidasPoland(target.lon, target.lat);
    }

    const rubyKeywords = Array.from(
      new Set(
        deposits
          .map((d) => d.name)
          .concat(deposits.map((d) => d.mineral))
          .filter((v) => v && v.length >= 2)
      )
    ).slice(0, 6);

    return NextResponse.json({
      query: rawQuery,
      locationQuery,
      intentTokens,
      isGeoIntent,
      target,
      kameleonMode: target?.inPoland
        ? isGeoIntent
          ? 'Geoportal HD + PIG-PIB MIDAS'
          : 'Geoportal HD (Polska)'
        : 'Satelita Globalny',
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
