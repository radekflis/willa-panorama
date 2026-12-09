import { NextResponse } from 'next/server';

type Pt = [number, number]; // [lat, lng]

interface TerrainPayload {
  waterPolygons: Pt[][];
  shoreLines: Pt[][];
  forestPolygons: Pt[][];
  roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }>;
  weather: {
    windSpeedKmh: number;
    windDirDeg: number;
    cloudCover: number;
    precipitation: number;
  };
  osmOk: boolean;
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

function simplifyLine(coords: Pt[], maxPts: number): Pt[] {
  if (coords.length <= maxPts) return coords;
  const step = Math.ceil(coords.length / maxPts);
  const out: Pt[] = [];
  for (let i = 0; i < coords.length; i += step) {
    out.push(coords[i]);
  }
  const last = coords[coords.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

async function fetchWeather(lat: number, lng: number) {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&current=wind_speed_10m,wind_direction_10m,cloud_cover,precipitation`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error('weather status');
    const json = await res.json();
    const c = json?.current || {};
    return {
      windSpeedKmh: Number.isFinite(Number(c.wind_speed_10m)) ? Number(c.wind_speed_10m) : 14,
      windDirDeg: Number.isFinite(Number(c.wind_direction_10m)) ? Number(c.wind_direction_10m) : 250,
      cloudCover: Number.isFinite(Number(c.cloud_cover)) ? Number(c.cloud_cover) / 100 : 0.45,
      precipitation: Number.isFinite(Number(c.precipitation)) ? Number(c.precipitation) : 0,
    };
  } catch {
    return { windSpeedKmh: 14, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 };
  }
}

async function fetchOverpass(s: number, w: number, n: number, e: number) {
  const bbox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const query = `
[out:json][timeout:8];
(
  way["natural"="water"](${bbox});
  way["landuse"="reservoir"](${bbox});
  way["natural"="coastline"](${bbox});
  way["waterway"="riverbank"](${bbox});
  way["landuse"="forest"](${bbox});
  way["natural"="wood"](${bbox});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential)$"](${bbox});
);
out geom qt 260;
`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'SprytoLupa-LivingTerrain/1.0',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(8500),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const elements = Array.isArray(json?.elements) ? json.elements : [];

      const waterPolygons: Pt[][] = [];
      const shoreLines: Pt[][] = [];
      const forestPolygons: Pt[][] = [];
      const roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }> = [];

      for (const el of elements) {
        if (!Array.isArray(el?.geometry) || el.geometry.length < 2) continue;
        const tags = (el.tags || {}) as Record<string, string>;
        const pts: Pt[] = el.geometry
          .map((g: { lat: number; lon: number }) => [Number(g.lat), Number(g.lon)] as Pt)
          .filter((p: Pt) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (pts.length < 2) continue;

        if (tags.natural === 'coastline') {
          if (shoreLines.length < 40) shoreLines.push(simplifyLine(pts, 70));
        } else if (
          tags.natural === 'water' ||
          tags.landuse === 'reservoir' ||
          tags.waterway === 'riverbank'
        ) {
          if (pts.length >= 3 && waterPolygons.length < 45) {
            const simple = simplifyLine(pts, 75);
            waterPolygons.push(simple);
            shoreLines.push(simple);
          }
        } else if (tags.landuse === 'forest' || tags.natural === 'wood') {
          if (pts.length >= 3 && forestPolygons.length < 45) {
            forestPolygons.push(simplifyLine(pts, 65));
          }
        } else if (tags.highway) {
          if (roads.length < 95) {
            const major = /^(motorway|trunk|primary|secondary)$/.test(tags.highway);
            roads.push({
              kind: major ? 'major' : 'minor',
              points: simplifyLine(pts, 45),
            });
          }
        }
      }

      return { waterPolygons, shoreLines, forestPolygons, roads, osmOk: true };
    } catch {
      continue;
    }
  }

  return {
    waterPolygons: [] as Pt[][],
    shoreLines: [] as Pt[][],
    forestPolygons: [] as Pt[][],
    roads: [] as Array<{ kind: 'major' | 'minor'; points: Pt[] }>,
    osmOk: false,
  };
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const s = Number(body?.south);
    const w = Number(body?.west);
    const n = Number(body?.north);
    const e = Number(body?.east);
    const zoom = Number(body?.zoom ?? 12);

    if (![s, w, n, e].every(Number.isFinite)) {
      return NextResponse.json({ error: 'Invalid bbox' }, { status: 400 });
    }

    const cLat = (s + n) * 0.5;
    const cLng = (w + e) * 0.5;
    const span = Math.max(Math.abs(n - s), Math.abs(e - w));

    const weatherPromise = fetchWeather(cLat, cLng);
    // Przy dużym oddaleniu nie przeciążamy Overpass — lecą cienie chmur i wiatr
    const shouldFetchOsm = zoom >= 11 && span <= 0.45;
    const osmPromise = shouldFetchOsm
      ? fetchOverpass(s, w, n, e)
      : Promise.resolve({
          waterPolygons: [] as Pt[][],
          shoreLines: [] as Pt[][],
          forestPolygons: [] as Pt[][],
          roads: [] as Array<{ kind: 'major' | 'minor'; points: Pt[] }>,
          osmOk: false,
        });

    const [weather, osm] = await Promise.all([weatherPromise, osmPromise]);

    const payload: TerrainPayload = {
      ...osm,
      weather,
    };

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Terrain vector error' },
      { status: 500 }
    );
  }
}
