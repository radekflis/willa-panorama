import { NextResponse } from 'next/server';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { gunzipSync } from 'node:zlib';

type Pt = [number, number]; // [lat, lng]

interface TileConfig {
  template: string;
  maxzoom: number;
  fetchedAt: number;
}

let cachedTileConfig: TileConfig | null = null;

async function getTileConfig(): Promise<TileConfig> {
  const now = Date.now();
  if (cachedTileConfig && now - cachedTileConfig.fetchedAt < 10 * 60 * 1000) {
    return cachedTileConfig;
  }
  const res = await fetch('https://tiles.openfreemap.org/planet', {
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`OpenFreeMap HTTP ${res.status}`);
  const tj = await res.json();
  const template = Array.isArray(tj?.tiles) && tj.tiles[0] ? String(tj.tiles[0]) : '';
  const maxzoom = Number.isFinite(Number(tj?.maxzoom)) ? Number(tj.maxzoom) : 14;
  if (!template) throw new Error('Brak szablonu kafelków OpenFreeMap');
  cachedTileConfig = { template, maxzoom, fetchedAt: now };
  return cachedTileConfig;
}

function lng2tile(lng: number, z: number) {
  return Math.floor(((lng + 180) / 360) * Math.pow(2, z));
}

function lat2tile(lat: number, z: number) {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, z)
  );
}

function roundPt(lng: number, lat: number): Pt {
  return [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5];
}

function simplifyCoords(raw: number[][], maxPts: number): Pt[] {
  if (raw.length <= maxPts) {
    return raw.map((c) => roundPt(c[0], c[1]));
  }
  const step = Math.ceil(raw.length / maxPts);
  const out: Pt[] = [];
  for (let i = 0; i < raw.length; i += step) {
    out.push(roundPt(raw[i][0], raw[i][1]));
  }
  const last = raw[raw.length - 1];
  out.push(roundPt(last[0], last[1]));
  return out;
}

async function fetchWeather(lat: number, lng: number) {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&current=wind_speed_10m,wind_direction_10m,cloud_cover,precipitation`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error('weather');
    const json = await res.json();
    const c = json?.current || {};
    return {
      windSpeedKmh: Number.isFinite(Number(c.wind_speed_10m)) ? Number(c.wind_speed_10m) : 12,
      windDirDeg: Number.isFinite(Number(c.wind_direction_10m)) ? Number(c.wind_direction_10m) : 250,
      cloudCover: Number.isFinite(Number(c.cloud_cover)) ? Number(c.cloud_cover) / 100 : 0.45,
      precipitation: Number.isFinite(Number(c.precipitation)) ? Number(c.precipitation) : 0,
    };
  } catch {
    return { windSpeedKmh: 12, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 };
  }
}

async function fetchMvtTile(template: string, z: number, x: number, y: number) {
  const url = template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;
  let bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const unzipped = gunzipSync(bytes);
    bytes = new Uint8Array(unzipped.buffer, unzipped.byteOffset, unzipped.byteLength);
  }
  return new VectorTile(new Pbf(bytes));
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

    const weatherPromise = fetchWeather(cLat, cLng);
    const cfg = await getTileConfig();

    // Dobór poziomu kafelków tak, by zawsze pobrać maks. 6 kafelków dla dowolnego zbliżenia
    let tileZ = Math.min(cfg.maxzoom, Math.max(4, Math.floor(zoom)));
    let xMin = 0;
    let xMax = 0;
    let yMin = 0;
    let yMax = 0;

    while (tileZ >= 4) {
      const maxIndex = Math.pow(2, tileZ) - 1;
      xMin = Math.max(0, Math.min(maxIndex, lng2tile(w, tileZ)));
      xMax = Math.max(0, Math.min(maxIndex, lng2tile(e, tileZ)));
      yMin = Math.max(0, Math.min(maxIndex, lat2tile(n, tileZ)));
      yMax = Math.max(0, Math.min(maxIndex, lat2tile(s, tileZ)));
      const count = (xMax - xMin + 1) * (yMax - yMin + 1);
      if (count <= 6 || tileZ === 4) break;
      tileZ--;
    }

    const coords: Array<{ x: number; y: number }> = [];
    for (let x = xMin; x <= xMax; x++) {
      for (let y = yMin; y <= yMax; y++) {
        if (coords.length < 6) coords.push({ x, y });
      }
    }

    const [weather, tiles] = await Promise.all([
      weatherPromise,
      Promise.all(coords.map((c) => fetchMvtTile(cfg.template, tileZ, c.x, c.y).catch(() => null))),
    ]);

    const waterPolygons: Pt[][][] = []; // array of polygons -> array of rings -> array of [lat, lng]
    const forestPolygons: Pt[][] = [];
    const sandPolygons: Pt[][] = [];
    const roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }> = [];

    for (let tIdx = 0; tIdx < tiles.length; tIdx++) {
      const vt = tiles[tIdx];
      if (!vt) continue;
      const { x, y } = coords[tIdx];

      // 1. Woda (jeziora, morza, rzeki, zbiorniki)
      const waterLayer = vt.layers['water'];
      if (waterLayer) {
        for (let i = 0; i < waterLayer.length && waterPolygons.length < 80; i++) {
          const gj = waterLayer.feature(i).toGeoJSON(x, y, tileZ);
          if (gj.geometry.type === 'Polygon') {
            const rings = gj.geometry.coordinates
              .map((ring) => simplifyCoords(ring, 140))
              .filter((r) => r.length >= 3);
            if (rings.length > 0) waterPolygons.push(rings);
          } else if (gj.geometry.type === 'MultiPolygon') {
            for (const poly of gj.geometry.coordinates) {
              if (waterPolygons.length >= 80) break;
              const rings = poly
                .map((ring) => simplifyCoords(ring, 120))
                .filter((r) => r.length >= 3);
              if (rings.length > 0) waterPolygons.push(rings);
            }
          }
        }
      }

      // 2. Lasy, łąki, krzewy i piasek/wydmy
      const landcover = vt.layers['landcover'];
      if (landcover) {
        for (let i = 0; i < landcover.length; i++) {
          const f = landcover.feature(i);
          const cls = String(f.properties?.class || '');
          const isGreen = cls === 'wood' || cls === 'grass' || cls === 'farmland' || cls === 'wetland';
          const isSand = cls === 'sand';
          if (!isGreen && !isSand) continue;

          const gj = f.toGeoJSON(x, y, tileZ);
          const target = isSand ? sandPolygons : forestPolygons;
          const limit = isSand ? 40 : 100;
          if (target.length >= limit) continue;

          if (gj.geometry.type === 'Polygon' && gj.geometry.coordinates[0]) {
            const ring = simplifyCoords(gj.geometry.coordinates[0], 85);
            if (ring.length >= 3) target.push(ring);
          } else if (gj.geometry.type === 'MultiPolygon') {
            for (const poly of gj.geometry.coordinates) {
              if (target.length >= limit) break;
              if (poly[0]) {
                const ring = simplifyCoords(poly[0], 75);
                if (ring.length >= 3) target.push(ring);
              }
            }
          }
        }
      }

      const parkLayer = vt.layers['park'];
      if (parkLayer) {
        for (let i = 0; i < parkLayer.length && forestPolygons.length < 110; i++) {
          const gj = parkLayer.feature(i).toGeoJSON(x, y, tileZ);
          if (gj.geometry.type === 'Polygon' && gj.geometry.coordinates[0]) {
            const ring = simplifyCoords(gj.geometry.coordinates[0], 80);
            if (ring.length >= 3) forestPolygons.push(ring);
          }
        }
      }

      // 3. Drogi (główne i lokalne)
      const transport = vt.layers['transportation'];
      if (transport && zoom >= 11) {
        for (let i = 0; i < transport.length && roads.length < 120; i++) {
          const f = transport.feature(i);
          const cls = String(f.properties?.class || '');
          const isMajor =
            cls === 'motorway' ||
            cls === 'trunk' ||
            cls === 'primary' ||
            cls === 'secondary' ||
            cls === 'tertiary';
          const isMinor = cls === 'minor' || cls === 'service';
          if (!isMajor && !isMinor) continue;

          const gj = f.toGeoJSON(x, y, tileZ);
          const kind: 'major' | 'minor' = isMajor ? 'major' : 'minor';
          if (gj.geometry.type === 'LineString') {
            const pts = simplifyCoords(gj.geometry.coordinates, 55);
            if (pts.length >= 2) roads.push({ kind, points: pts });
          } else if (gj.geometry.type === 'MultiLineString') {
            for (const line of gj.geometry.coordinates) {
              if (roads.length >= 120) break;
              const pts = simplifyCoords(line, 50);
              if (pts.length >= 2) roads.push({ kind, points: pts });
            }
          }
        }
      }
    }

    return NextResponse.json({
      ok: true,
      tileZ,
      tileCount: tiles.filter(Boolean).length,
      waterPolygons,
      forestPolygons,
      sandPolygons,
      roads,
      weather,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Błąd wektorów',
        waterPolygons: [],
        forestPolygons: [],
        sandPolygons: [],
        roads: [],
        weather: { windSpeedKmh: 12, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 },
      },
      { status: 200 }
    );
  }
}
