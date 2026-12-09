import { NextResponse } from 'next/server';

type Pt = [number, number];

interface OverpassGeom {
  lat: number;
  lon: number;
}

interface OverpassMember {
  type?: string;
  role?: string;
  geometry?: OverpassGeom[];
}

interface OverpassElement {
  type: 'way' | 'relation';
  tags?: Record<string, string>;
  geometry?: OverpassGeom[];
  members?: OverpassMember[];
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];

function simplifyLine(coords: Pt[], maxPts: number): Pt[] {
  if (coords.length <= maxPts) return coords;
  const step = Math.ceil(coords.length / maxPts);
  const out: Pt[] = [];
  for (let i = 0; i < coords.length; i += step) out.push(coords[i]);
  const last = coords[coords.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

function samePt(a: Pt, b: Pt) {
  return Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5;
}

function stitchRings(segments: Pt[][]): Pt[][] {
  const pool = segments.filter((s) => s.length >= 2).map((s) => [...s]);
  const rings: Pt[][] = [];

  while (pool.length > 0) {
    let ring = pool.shift()!;
    let merged = true;
    while (merged && !samePt(ring[0], ring[ring.length - 1])) {
      merged = false;
      const tail = ring[ring.length - 1];
      for (let i = 0; i < pool.length; i++) {
        const seg = pool[i];
        if (samePt(tail, seg[0])) {
          ring = ring.concat(seg.slice(1));
          pool.splice(i, 1);
          merged = true;
          break;
        }
        if (samePt(tail, seg[seg.length - 1])) {
          ring = ring.concat(seg.slice(0, -1).reverse());
          pool.splice(i, 1);
          merged = true;
          break;
        }
      }
    }
    if (ring.length >= 3) rings.push(simplifyLine(ring, 180));
  }
  return rings;
}

async function fetchWeather(lat: number, lng: number) {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&current=wind_speed_10m,wind_direction_10m,cloud_cover,precipitation`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error('weather');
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
[out:json][timeout:10];
(
  wr["natural"="water"](${bbox});
  wr["landuse"="reservoir"](${bbox});
  way["natural"="coastline"](${bbox});
  wr["waterway"="riverbank"](${bbox});
  wr["landuse"~"^(forest|meadow|grass|orchard)$"](${bbox});
  wr["natural"~"^(wood|scrub|grassland)$"](${bbox});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service)$"](${bbox});
);
out geom qt 260;
`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'SprytoLupa-LivingTerrain/1.2',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const elements: OverpassElement[] = Array.isArray(json?.elements) ? json.elements : [];

      const waterPolygons: Pt[][] = [];
      const shoreLines: Pt[][] = [];
      const forestPolygons: Pt[][] = [];
      const roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }> = [];

      const toPts = (geom?: OverpassGeom[]) =>
        (geom || [])
          .map((g) => [Number(g.lat), Number(g.lon)] as Pt)
          .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));

      for (const el of elements) {
        const tags = el.tags || {};
        const isWater =
          tags.natural === 'water' ||
          tags.landuse === 'reservoir' ||
          tags.waterway === 'riverbank';
        const isForest =
          /^(forest|meadow|grass|orchard)$/.test(tags.landuse || '') ||
          /^(wood|scrub|grassland)$/.test(tags.natural || '');

        if (el.type === 'relation' && Array.isArray(el.members)) {
          const outerSegs = el.members
            .filter((m) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry))
            .map((m) => toPts(m.geometry));
          const rings = stitchRings(outerSegs);
          for (const ring of rings) {
            if (isWater && waterPolygons.length < 40) {
              waterPolygons.push(ring);
              shoreLines.push(ring);
            } else if (isForest && forestPolygons.length < 60) {
              forestPolygons.push(ring);
            }
          }
          continue;
        }

        const pts = toPts(el.geometry);
        if (pts.length < 2) continue;

        if (tags.natural === 'coastline') {
          if (shoreLines.length < 50) shoreLines.push(simplifyLine(pts, 120));
        } else if (isWater && pts.length >= 3) {
          if (waterPolygons.length < 40) {
            const simple = simplifyLine(pts, 140);
            waterPolygons.push(simple);
            shoreLines.push(simple);
          }
        } else if (isForest && pts.length >= 3) {
          if (forestPolygons.length < 60) forestPolygons.push(simplifyLine(pts, 90));
        } else if (tags.highway) {
          if (roads.length < 110) {
            const major = /^(motorway|trunk|primary|secondary|tertiary)$/.test(tags.highway);
            roads.push({ kind: major ? 'major' : 'minor', points: simplifyLine(pts, 60) });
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
    const weatherOnly = Boolean(body?.weatherOnly);

    if (![s, w, n, e].every(Number.isFinite)) {
      return NextResponse.json({ error: 'Invalid bbox' }, { status: 400 });
    }

    const cLat = (s + n) * 0.5;
    const cLng = (w + e) * 0.5;
    const span = Math.max(Math.abs(n - s), Math.abs(e - w));

    const weatherPromise = fetchWeather(cLat, cLng);
    const shouldFetchOsm = !weatherOnly && zoom >= 11 && span <= 0.65;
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
    return NextResponse.json({ ...osm, weather });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Terrain vector error' },
      { status: 500 }
    );
  }
}
