'use client';

import React, { useEffect, useRef, useState } from 'react';

type Pt = [number, number];

interface TerrainVectors {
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

const CLIENT_OVERPASS = [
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

async function fetchOsmFromBrowser(
  s: number,
  w: number,
  n: number,
  e: number,
  signal: AbortSignal
) {
  const bbox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const query = `
[out:json][timeout:9];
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

  for (const endpoint of CLIENT_OVERPASS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal,
      });
      if (!res.ok) continue;
      const json = await res.json();
      const elements = Array.isArray(json?.elements) ? json.elements : [];

      const waterPolygons: Pt[][] = [];
      const shoreLines: Pt[][] = [];
      const forestPolygons: Pt[][] = [];
      const roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }> = [];

      const toPts = (geom?: Array<{ lat: number; lon: number }>) =>
        (geom || [])
          .map((g) => [Number(g.lat), Number(g.lon)] as Pt)
          .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));

      for (const el of elements) {
        const tags = (el.tags || {}) as Record<string, string>;
        const isWater =
          tags.natural === 'water' ||
          tags.landuse === 'reservoir' ||
          tags.waterway === 'riverbank';
        const isForest =
          /^(forest|meadow|grass|orchard)$/.test(tags.landuse || '') ||
          /^(wood|scrub|grassland)$/.test(tags.natural || '');

        if (el.type === 'relation' && Array.isArray(el.members)) {
          const outerSegs = el.members
            .filter((m: any) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry))
            .map((m: any) => toPts(m.geometry));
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
      if (signal.aborted) throw new Error('aborted');
      continue;
    }
  }
  return null;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2((a_pos.x + 1.0) * 0.5, (1.0 - a_pos.y) * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

varying vec2 v_uv;
uniform sampler2D u_mask;
uniform vec2 u_res;
uniform vec2 u_anchorPx;
uniform float u_metersPerPx;
uniform float u_time;
uniform vec2 u_windDir;
uniform float u_windSpeed;
uniform float u_cloudCover;
uniform float u_night;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(13.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Porter-Duff premultiplied source-over
vec4 over(vec3 col, float a, vec4 dst) {
  float ca = clamp(a, 0.0, 1.0);
  return vec4(col * ca + dst.rgb * (1.0 - ca), ca + dst.a * (1.0 - ca));
}

void main() {
  vec4 m = texture2D(u_mask, v_uv);
  float waterMask = m.r;
  float shoreMask = m.g;
  float forestMask = m.b;

  vec2 fragPx = v_uv * u_res;
  float mpp = max(0.15, u_metersPerPx);
  vec2 worldM = (fragPx - u_anchorPx) * mpp;

  // Adaptacyjna skala: wyraźne fale zarówno z bliska (zoom 18), jak i z daleka (zoom 12)
  float waveScale = 1.0 / max(1.8, mpp * 14.0);
  float windFactor = clamp(u_windSpeed / 22.0, 0.55, 2.2);

  vec2 wDir = normalize(u_windDir + vec2(0.0001, 0.0));
  vec2 crossDir = vec2(-wDir.y, wDir.x);

  vec4 acc = vec4(0.0);

  // 1. WODA: kierunkowe fale, głębia i iskrzące refleksy słońca/księżyca
  if (waterMask > 0.04) {
    vec2 wp = worldM * waveScale;
    float n1 = fbm(wp * 0.28 - wDir * u_time * (0.42 + windFactor * 0.35));
    float w1 = sin(dot(wp, wDir) * 1.15 - u_time * (1.7 + windFactor * 0.9) + n1 * 4.5);
    float w2 = sin(dot(wp, normalize(wDir * 0.72 + crossDir * 0.68)) * 1.85 - u_time * (1.35 + windFactor * 0.7) + n1 * 3.2);
    float w3 = sin(dot(wp, normalize(wDir * 0.65 - crossDir * 0.76)) * 2.75 - u_time * 2.1 + n1 * 2.4);

    float waveH = (w1 * 0.48 + w2 * 0.34 + w3 * 0.18) * 0.5 + 0.5;
    float crest = smoothstep(0.55, 0.95, waveH);
    float sparkle = pow(waveH, 7.0);

    vec3 dayBase = mix(vec3(0.08, 0.34, 0.52), vec3(0.74, 0.92, 0.98), crest);
    dayBase = mix(dayBase, vec3(1.0, 1.0, 1.0), sparkle);
    vec3 nightBase = mix(vec3(0.04, 0.14, 0.30), vec3(0.45, 0.72, 0.96), crest);
    nightBase = mix(nightBase, vec3(0.88, 0.95, 1.0), sparkle);

    vec3 waterCol = mix(dayBase, nightBase, u_night);
    float wAlpha = waterMask * (0.08 + crest * 0.24 + sparkle * mix(0.52, 0.36, u_night));
    acc = over(waterCol, wAlpha, acc);
  }

  // 2. LINIA BRZEGOWA: piana i przybój ściśle po mokrej stronie brzegu
  float wetShore = shoreMask * smoothstep(0.06, 0.32, waterMask);
  if (wetShore > 0.03) {
    vec2 sp = worldM * waveScale;
    float nShore = fbm(sp * 0.65 - wDir * u_time * 0.45);
    // Dwie nakładające się fale dobiegające cyklicznie do brzegu
    float surf1 = sin(shoreMask * 16.0 - u_time * (2.1 + windFactor * 0.7) + nShore * 4.5);
    float surf2 = sin(shoreMask * 10.0 - u_time * (1.4 + windFactor * 0.5) + nShore * 3.2 + 1.8);
    float foamCrest = smoothstep(0.32, 0.90, max(surf1, surf2 * 0.85));
    float innerEdge = smoothstep(0.55, 0.96, shoreMask) * (0.50 + 0.50 * nShore);

    float foamIntensity = clamp(foamCrest * smoothstep(0.04, 0.35, wetShore) * 0.85 + innerEdge * 0.55, 0.0, 1.0);
    vec3 foamCol = mix(vec3(0.95, 0.98, 1.0), vec3(0.58, 0.78, 0.94), u_night);
    float fAlpha = foamIntensity * mix(0.72, 0.42, u_night);
    acc = over(foamCol, fAlpha, acc);
  }

  // 3. LASY I ZIELEŃ: żywe podmuchy wiatru przesuwające się po koronach i trawach
  if (forestMask > 0.05) {
    vec2 fp = worldM * (waveScale * 0.55);
    float gust = fbm(fp * 0.22 - wDir * u_time * (0.65 + windFactor * 0.95));
    float canopy = fbm(fp * 1.15 + wDir * sin(u_time * 1.45 + gust * 4.0) * 0.55);
    float waveLight = smoothstep(0.46, 0.82, gust * 0.62 + canopy * 0.38);
    float waveDark = smoothstep(0.45, 0.18, gust * 0.70 + canopy * 0.30);

    vec3 sunLeaf = mix(vec3(0.60, 0.82, 0.38), vec3(0.16, 0.34, 0.26), u_night);
    vec3 shadeLeaf = vec3(0.03, 0.10, 0.05);

    acc = over(sunLeaf, forestMask * waveLight * mix(0.24, 0.10, u_night), acc);
    acc = over(shadeLeaf, forestMask * waveDark * mix(0.18, 0.08, u_night), acc);
  }

  // 4. CIENIE CHMUR 3D: skalowane adaptacyjnie do aktualnego zbliżenia
  float cloudCellM = max(140.0, mpp * 420.0);
  float cField = fbm((worldM / cloudCellM) - wDir * u_time * (0.045 + windFactor * 0.035));
  float cShadow = smoothstep(0.46, 0.78, cField) * mix(0.18, 0.34, clamp(u_cloudCover, 0.25, 1.0));
  cShadow *= (1.0 - u_night * 0.75);

  if (cShadow > 0.005) {
    acc = over(vec3(0.02, 0.05, 0.12), cShadow, acc);
  }

  gl_FragColor = acc;
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn('LivingTerrain shader compile:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export function LivingTerrainLayer({ map }: { map: google.maps.Map | null }) {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [nightMode, setNightMode] = useState(false);
  const [status, setStatus] = useState('Skanowanie wektorów OSM...');

  const enabledRef = useRef(enabled);
  const nightRef = useRef(nightMode);
  enabledRef.current = enabled;
  nightRef.current = nightMode;

  const vectorsRef = useRef<TerrainVectors>({
    waterPolygons: [],
    shoreLines: [],
    forestPolygons: [],
    roads: [],
    weather: { windSpeedKmh: 12, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 },
    osmOk: false,
  });

  useEffect(() => {
    if (!map) return;
    const div = map.getDiv();
    if (!div) return;
    div.style.transition = 'filter 0.65s ease';
    div.style.filter =
      enabled && nightMode
        ? 'brightness(0.38) contrast(1.28) saturate(0.68) hue-rotate(192deg)'
        : 'none';
    return () => {
      div.style.filter = 'none';
    };
  }, [map, enabled, nightMode]);

  useEffect(() => {
    if (!map) return;
    const glCanvas = glCanvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!glCanvas || !fxCanvas) return;

    const mapDiv = map.getDiv();
    const maskCanvas = document.createElement('canvas');
    const maskCtx = maskCanvas.getContext('2d');
    const fxCtx = fxCanvas.getContext('2d');

    let cssW = 1;
    let cssH = 1;
    let maskDirty = true;
    let anchorLatLng = new google.maps.LatLng(50.967, 16.615);

    const overlay = new google.maps.OverlayView();
    overlay.onAdd = () => {
      maskDirty = true;
    };
    overlay.draw = () => {
      maskDirty = true;
    };
    overlay.onRemove = () => {};
    overlay.setMap(map);

    const gl = glCanvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    });

    let program: WebGLProgram | null = null;
    let maskTex: WebGLTexture | null = null;
    let uniforms: Record<string, WebGLUniformLocation | null> = {};

    if (gl) {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      if (vs && fs) {
        program = gl.createProgram();
        if (program) {
          gl.attachShader(program, vs);
          gl.attachShader(program, fs);
          gl.linkProgram(program);
          if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(
              gl.ARRAY_BUFFER,
              new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
              gl.STATIC_DRAW
            );
            const loc = gl.getAttribLocation(program, 'a_pos');
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

            maskTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, maskTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

            uniforms = {
              u_mask: gl.getUniformLocation(program, 'u_mask'),
              u_res: gl.getUniformLocation(program, 'u_res'),
              u_anchorPx: gl.getUniformLocation(program, 'u_anchorPx'),
              u_metersPerPx: gl.getUniformLocation(program, 'u_metersPerPx'),
              u_time: gl.getUniformLocation(program, 'u_time'),
              u_windDir: gl.getUniformLocation(program, 'u_windDir'),
              u_windSpeed: gl.getUniformLocation(program, 'u_windSpeed'),
              u_cloudCover: gl.getUniformLocation(program, 'u_cloudCover'),
              u_night: gl.getUniformLocation(program, 'u_night'),
            };
          }
        }
      }
    }

    const syncSize = () => {
      const rect = mapDiv.getBoundingClientRect();
      cssW = Math.max(1, Math.floor(rect.width));
      cssH = Math.max(1, Math.floor(rect.height));

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      glCanvas.style.left = `${rect.left}px`;
      glCanvas.style.top = `${rect.top}px`;
      glCanvas.style.width = `${cssW}px`;
      glCanvas.style.height = `${cssH}px`;
      glCanvas.width = Math.floor(cssW * dpr);
      glCanvas.height = Math.floor(cssH * dpr);

      fxCanvas.style.left = `${rect.left}px`;
      fxCanvas.style.top = `${rect.top}px`;
      fxCanvas.style.width = `${cssW}px`;
      fxCanvas.style.height = `${cssH}px`;
      fxCanvas.width = Math.floor(cssW * dpr);
      fxCanvas.height = Math.floor(cssH * dpr);

      maskCanvas.width = Math.max(2, Math.floor(cssW * 0.5));
      maskCanvas.height = Math.max(2, Math.floor(cssH * 0.5));
      maskDirty = true;
    };
    syncSize();
    window.addEventListener('resize', syncSize);

    let fetchAbort: AbortController | null = null;
    let lastOkKey = '';
    let fetchTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleVectorFetch = () => {
      if (fetchTimer) clearTimeout(fetchTimer);
      fetchTimer = setTimeout(async () => {
        const bounds = map.getBounds();
        const zoom = map.getZoom() ?? 12;
        if (!bounds) return;

        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        const span = Math.max(Math.abs(ne.lat() - sw.lat()), Math.abs(ne.lng() - sw.lng()));
        const key = `${sw.lat().toFixed(3)},${sw.lng().toFixed(3)},${ne.lat().toFixed(3)},${ne.lng().toFixed(3)},${Math.round(zoom)}`;
        if (key === lastOkKey && vectorsRef.current.osmOk) return;

        const center = bounds.getCenter();
        anchorLatLng = new google.maps.LatLng(
          Math.round(center.lat() * 100) / 100,
          Math.round(center.lng() * 100) / 100
        );

        fetchAbort?.abort();
        fetchAbort = new AbortController();
        const sig = fetchAbort.signal;

        const shouldFetchOsm = zoom >= 11 && span <= 0.65;
        setStatus(shouldFetchOsm ? 'Wczytuję fale, lasy i drogi...' : 'Chmury 3D · przybliż po fale i ruch');

        try {
          // 1. Pogoda zawsze lekka z backendu, a OSM najpierw prosto z przeglądarki (omija limity IP Vercela)
          const weatherPromise = fetch('/api/sprytolupa/terrain-vectors', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: sig,
            body: JSON.stringify({
              south: sw.lat(),
              west: sw.lng(),
              north: ne.lat(),
              east: ne.lng(),
              zoom,
              weatherOnly: true,
            }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);

          let osmData = shouldFetchOsm
            ? await fetchOsmFromBrowser(sw.lat(), sw.lng(), ne.lat(), ne.lng(), sig)
            : null;

          // Fallback serwerowy, jeśli przeglądarka nie dosięgnie Overpass
          if (shouldFetchOsm && !osmData && !sig.aborted) {
            const srvRes = await fetch('/api/sprytolupa/terrain-vectors', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: sig,
              body: JSON.stringify({
                south: sw.lat(),
                west: sw.lng(),
                north: ne.lat(),
                east: ne.lng(),
                zoom,
              }),
            });
            if (srvRes.ok) {
              const srvJson = await srvRes.json();
              if (srvJson?.osmOk) osmData = srvJson;
            }
          }

          const weatherJson = await weatherPromise;
          if (sig.aborted) return;

          const weather = weatherJson?.weather || vectorsRef.current.weather;
          if (osmData) {
            vectorsRef.current = { ...osmData, weather };
            lastOkKey = key;
          } else {
            vectorsRef.current = { ...vectorsRef.current, weather };
          }
          maskDirty = true;

          const v = vectorsRef.current;
          const wKmh = Math.round(v.weather.windSpeedKmh);
          setStatus(
            v.osmOk
              ? `💨 ${wKmh} km/h · 🌊 ${v.waterPolygons.length} · 🌲 ${v.forestPolygons.length} · 🛣 ${v.roads.length}`
              : `💨 ${wKmh} km/h · Chmury 3D (przesuń lekko po OSM)`
          );
        } catch {
          // Przerwane kolejnym ruchem mapy
        }
      }, 360);
    };

    const listeners = [
      map.addListener('bounds_changed', () => {
        maskDirty = true;
      }),
      map.addListener('zoom_changed', () => {
        maskDirty = true;
      }),
      map.addListener('idle', () => {
        maskDirty = true;
        scheduleVectorFetch();
      }),
    ];
    scheduleVectorFetch();

    const redrawMask = () => {
      if (!maskCtx || !gl || !maskTex) return;
      const proj = overlay.getProjection();
      if (!proj) return;

      const mw = maskCanvas.width;
      const mh = maskCanvas.height;
      const sx = mw / cssW;
      const sy = mh / cssH;

      maskCtx.globalCompositeOperation = 'source-over';
      maskCtx.fillStyle = '#000000';
      maskCtx.fillRect(0, 0, mw, mh);

      maskCtx.globalCompositeOperation = 'lighter';

      const { waterPolygons, shoreLines, forestPolygons } = vectorsRef.current;

      // R: woda
      if (waterPolygons.length > 0) {
        maskCtx.fillStyle = 'rgb(255, 0, 0)';
        for (const poly of waterPolygons) {
          maskCtx.beginPath();
          for (let i = 0; i < poly.length; i++) {
            const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(poly[i][0], poly[i][1]));
            if (!px) continue;
            const x = px.x * sx;
            const y = px.y * sy;
            if (i === 0) maskCtx.moveTo(x, y);
            else maskCtx.lineTo(x, y);
          }
          maskCtx.closePath();
          maskCtx.fill();
        }
      }

      // G: strefa linii brzegowej (gradient w głąb wody)
      if (shoreLines.length > 0) {
        maskCtx.lineJoin = 'round';
        maskCtx.lineCap = 'round';
        const layers = [
          { w: 22, a: 0.20 },
          { w: 13, a: 0.35 },
          { w: 6, a: 0.55 },
        ];
        for (const layer of layers) {
          maskCtx.strokeStyle = `rgba(0, 255, 0, ${layer.a})`;
          maskCtx.lineWidth = layer.w;
          for (const line of shoreLines) {
            maskCtx.beginPath();
            for (let i = 0; i < line.length; i++) {
              const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(line[i][0], line[i][1]));
              if (!px) continue;
              const x = px.x * sx;
              const y = px.y * sy;
              if (i === 0) maskCtx.moveTo(x, y);
              else maskCtx.lineTo(x, y);
            }
            maskCtx.stroke();
          }
        }
      }

      // B: lasy, łąki i zieleń
      if (forestPolygons.length > 0) {
        maskCtx.fillStyle = 'rgb(0, 0, 255)';
        for (const poly of forestPolygons) {
          maskCtx.beginPath();
          for (let i = 0; i < poly.length; i++) {
            const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(poly[i][0], poly[i][1]));
            if (!px) continue;
            const x = px.x * sx;
            const y = px.y * sy;
            if (i === 0) maskCtx.moveTo(x, y);
            else maskCtx.lineTo(x, y);
          }
          maskCtx.closePath();
          maskCtx.fill();
        }
      }

      gl.bindTexture(gl.TEXTURE_2D, maskTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, maskCanvas);
      maskDirty = false;
    };

    let raf = 0;
    const t0 = performance.now();

    const frame = () => {
      const now = (performance.now() - t0) * 0.001;
      const isEnabled = enabledRef.current;
      const isNight = nightRef.current;

      if (!isEnabled) {
        if (gl) {
          gl.viewport(0, 0, glCanvas.width, glCanvas.height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        fxCtx?.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        raf = requestAnimationFrame(frame);
        return;
      }

      const proj = overlay.getProjection();
      const zoom = map.getZoom() ?? 12;
      const center = map.getCenter();
      const lat = center ? center.lat() : 50.967;
      const metersPerPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);

      if (maskDirty && proj) {
        redrawMask();
      }

      if (gl && program && maskTex && proj) {
        const aPx = proj.fromLatLngToContainerPixel(anchorLatLng);
        const w = vectorsRef.current.weather;
        const rad = ((w.windDirDeg + 180) * Math.PI) / 180;
        const dpr = glCanvas.width / cssW;

        gl.viewport(0, 0, glCanvas.width, glCanvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        gl.uniform1i(uniforms.u_mask, 0);
        gl.uniform2f(uniforms.u_res, glCanvas.width, glCanvas.height);
        gl.uniform2f(
          uniforms.u_anchorPx,
          (aPx ? aPx.x : cssW * 0.5) * dpr,
          (aPx ? aPx.y : cssH * 0.5) * dpr
        );
        gl.uniform1f(uniforms.u_metersPerPx, metersPerPx / dpr);
        gl.uniform1f(uniforms.u_time, now);
        gl.uniform2f(uniforms.u_windDir, Math.sin(rad), -Math.cos(rad));
        gl.uniform1f(uniforms.u_windSpeed, w.windSpeedKmh);
        gl.uniform1f(uniforms.u_cloudCover, w.cloudCover);
        gl.uniform1f(uniforms.u_night, isNight ? 1.0 : 0.0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      if (fxCtx && proj) {
        const dpr = fxCanvas.width / cssW;
        fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        fxCtx.save();
        fxCtx.scale(dpr, dpr);

        const roads = vectorsRef.current.roads;
        if (roads.length > 0 && zoom >= 12) {
          for (let rIdx = 0; rIdx < roads.length; rIdx++) {
            const road = roads[rIdx];
            if (!isNight && zoom < 15 && road.kind !== 'major') continue;

            const screenPts: Array<{ x: number; y: number }> = [];
            let totalLen = 0;
            for (let i = 0; i < road.points.length; i++) {
              const p = proj.fromLatLngToContainerPixel(
                new google.maps.LatLng(road.points[i][0], road.points[i][1])
              );
              if (!p) continue;
              if (screenPts.length > 0) {
                const prev = screenPts[screenPts.length - 1];
                totalLen += Math.hypot(p.x - prev.x, p.y - prev.y);
              }
              screenPts.push({ x: p.x, y: p.y });
            }
            if (screenPts.length < 2 || totalLen < 24) continue;

            if (isNight && road.kind === 'major') {
              fxCtx.strokeStyle = 'rgba(251, 191, 36, 0.18)';
              fxCtx.lineWidth = 3.5;
              fxCtx.beginPath();
              fxCtx.moveTo(screenPts[0].x, screenPts[0].y);
              for (let i = 1; i < screenPts.length; i++) fxCtx.lineTo(screenPts[i].x, screenPts[i].y);
              fxCtx.stroke();
            }

            const count = Math.min(isNight ? 5 : 3, Math.max(1, Math.floor(totalLen / (isNight ? 85 : 170))));
            const speedPx = (road.kind === 'major' ? 42 : 22) * Math.max(0.55, (zoom - 11) * 0.35);

            for (let c = 0; c < count; c++) {
              const dir = c % 2 === 0 ? 1 : -1;
              const phase = ((now * speedPx + rIdx * 47 + c * (totalLen / count)) % totalLen + totalLen) % totalLen;
              const targetDist = dir === 1 ? phase : totalLen - phase;

              let accDist = 0;
              for (let i = 1; i < screenPts.length; i++) {
                const a = screenPts[i - 1];
                const b = screenPts[i];
                const seg = Math.hypot(b.x - a.x, b.y - a.y);
                if (accDist + seg >= targetDist && seg > 0.01) {
                  const t = (targetDist - accDist) / seg;
                  const vx = a.x + (b.x - a.x) * t;
                  const vy = a.y + (b.y - a.y) * t;
                  const ux = ((b.x - a.x) / seg) * dir;
                  const uy = ((b.y - a.y) / seg) * dir;

                  if (isNight) {
                    fxCtx.fillStyle = 'rgba(255, 248, 220, 0.95)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + ux * 2.0, vy + uy * 2.0, 2.2, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(244, 63, 94, 0.90)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx - ux * 2.4, vy - uy * 2.4, 1.8, 0, Math.PI * 2);
                    fxCtx.fill();
                  } else {
                    fxCtx.fillStyle = 'rgba(15, 23, 42, 0.52)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + 1.2, vy + 1.2, 2.2, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx, vy, 1.8, 0, Math.PI * 2);
                    fxCtx.fill();
                  }
                  break;
                }
                accDist += seg;
              }
            }
          }
        }
        fxCtx.restore();
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      if (fetchTimer) clearTimeout(fetchTimer);
      fetchAbort?.abort();
      window.removeEventListener('resize', syncSize);
      listeners.forEach((l) => google.maps.event.removeListener(l));
      overlay.setMap(null);
    };
  }, [map]);

  return (
    <>
      <canvas
        ref={glCanvasRef}
        aria-hidden="true"
        style={{ position: 'fixed', pointerEvents: 'none', zIndex: 5 }}
      />
      <canvas
        ref={fxCanvasRef}
        aria-hidden="true"
        style={{ position: 'fixed', pointerEvents: 'none', zIndex: 6 }}
      />

      {/* Kompaktowy panel pod górnym paskiem — zero kolizji z lupą */}
      <div
        style={{
          position: 'fixed',
          top: 62,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 45,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: '6px 12px',
          borderRadius: 999,
          background: nightMode ? 'rgba(8, 15, 32, 0.88)' : 'rgba(6, 46, 36, 0.86)',
          border: '1px solid rgba(110, 231, 183, 0.45)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 11.5,
          fontFamily: 'system-ui, sans-serif',
          boxShadow: '0 8px 20px rgba(0,0,0,0.28)',
          maxWidth: '94vw',
        }}
      >
        <button
          type="button"
          onClick={() => setEnabled((v) => !v)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '3.5px 10px',
            background: enabled ? '#10b981' : 'rgba(255,255,255,0.16)',
            color: enabled ? '#022c22' : '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          Żywy Teren: {enabled ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          onClick={() => setNightMode((v) => !v)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '3.5px 10px',
            background: nightMode ? '#f59e0b' : 'rgba(255,255,255,0.16)',
            color: nightMode ? '#0f172a' : '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          {nightMode ? '🌙 Noc' : '☀ Dzień'}
        </button>

        <span style={{ color: '#a7f3d0', fontSize: 10.5, whiteSpace: 'nowrap' }}>
          {status}
        </span>
      </div>
    </>
  );
}
