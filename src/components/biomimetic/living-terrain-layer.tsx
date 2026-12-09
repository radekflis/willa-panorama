'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';

interface RoadPolyline {
  kind: 'major' | 'minor';
  coords: Array<[number, number]>;
}

interface WeatherState {
  windSpeedKmh: number;
  windDirDeg: number;
  cloudCover: number;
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
uniform float u_hasMask;
uniform vec2 u_cssRes;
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

vec4 over(vec3 col, float a, vec4 dst) {
  float ca = clamp(a, 0.0, 1.0);
  return vec4(col * ca + dst.rgb * (1.0 - ca), ca + dst.a * (1.0 - ca));
}

// Próbuje otoczenie piksela wody, aby wykryć dokładną odległość od linii brzegowej (zero szwów kafelków)
float sampleLandRing(vec2 uv, vec2 pxStep, float radPx) {
  float land = 0.0;
  float d = radPx * 0.7071;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(radPx, 0.0) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(-radPx, 0.0) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(0.0, radPx) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(0.0, -radPx) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(d, d) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(-d, d) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(d, -d) * pxStep, 0.0, 1.0)).r;
  land += 1.0 - texture2D(u_mask, clamp(uv + vec2(-d, -d) * pxStep, 0.0, 1.0)).r;
  return land * 0.125;
}

void main() {
  vec2 fragCss = v_uv * u_cssRes;
  vec2 pxStep = 1.0 / max(u_cssRes, vec2(1.0));
  float mpp = max(0.12, u_metersPerPx);
  vec2 worldM = (fragCss - u_anchorPx) * mpp;

  float waveScale = 1.0 / max(1.4, mpp * 12.0);
  float windFactor = clamp(u_windSpeed / 18.0, 0.65, 2.3);

  vec2 wDir = normalize(u_windDir + vec2(0.0001, 0.0));
  vec2 crossDir = vec2(-wDir.y, wDir.x);

  vec4 acc = vec4(0.0);

  if (u_hasMask > 0.5) {
    vec4 m = texture2D(u_mask, v_uv);
    float waterMask = m.r;
    float forestMask = m.b;

    // 1. WODA: kierunkowe fale, refleksy słońca i przybój przy linii brzegowej
    if (waterMask > 0.12) {
      vec2 wp = worldM * waveScale;
      float n1 = fbm(wp * 0.30 - wDir * u_time * (0.45 + windFactor * 0.35));
      float w1 = sin(dot(wp, wDir) * 1.25 - u_time * (1.85 + windFactor * 0.9) + n1 * 4.4);
      float w2 = sin(dot(wp, normalize(wDir * 0.70 + crossDir * 0.71)) * 1.95 - u_time * (1.45 + windFactor * 0.7) + n1 * 3.1);
      float w3 = sin(dot(wp, normalize(wDir * 0.62 - crossDir * 0.78)) * 2.85 - u_time * 2.25 + n1 * 2.3);

      float waveH = (w1 * 0.48 + w2 * 0.34 + w3 * 0.18) * 0.5 + 0.5;
      float crest = smoothstep(0.50, 0.94, waveH);
      float sparkle = pow(waveH, 6.0);

      vec3 dayWater = mix(vec3(0.08, 0.40, 0.60), vec3(0.78, 0.94, 1.0), crest);
      dayWater = mix(dayWater, vec3(1.0, 1.0, 1.0), sparkle);
      vec3 nightWater = mix(vec3(0.05, 0.16, 0.34), vec3(0.48, 0.76, 0.98), crest);
      nightWater = mix(nightWater, vec3(0.92, 0.97, 1.0), sparkle);

      vec3 waterCol = mix(dayWater, nightWater, u_night);
      float wAlpha = waterMask * (0.10 + crest * 0.28 + sparkle * mix(0.60, 0.40, u_night));
      acc = over(waterCol, wAlpha, acc);

      // Wykrywanie linii brzegowej (dwa pierścienie: bliski przybój + dalsza fala)
      float landNear = sampleLandRing(v_uv, pxStep, 8.0);
      float landFar = sampleLandRing(v_uv, pxStep, 22.0);
      float shoreZone = clamp(landNear * 1.15 + landFar * 0.85, 0.0, 1.0);

      if (shoreZone > 0.04) {
        float nShore = fbm(wp * 0.75 - wDir * u_time * 0.50);
        float surf1 = sin(shoreZone * 15.0 - u_time * (2.3 + windFactor * 0.7) + nShore * 4.2);
        float surf2 = sin(shoreZone * 9.5 - u_time * (1.55 + windFactor * 0.5) + nShore * 3.0 + 1.9);
        float foamCrest = smoothstep(0.22, 0.86, max(surf1, surf2 * 0.85));
        float edgeKiss = smoothstep(0.28, 0.78, landNear) * (0.50 + 0.50 * nShore);

        float foam = clamp(foamCrest * smoothstep(0.04, 0.30, shoreZone) * 0.92 + edgeKiss * 0.68, 0.0, 1.0);
        vec3 foamCol = mix(vec3(0.97, 0.99, 1.0), vec3(0.62, 0.82, 0.98), u_night);
        acc = over(foamCol, foam * mix(0.84, 0.48, u_night), acc);
      }
    }

    // 2. LASY, KRZEWY I TRAWY: organiczne fale wiatru przesuwające się po koronach
    if (forestMask > 0.12 && waterMask < 0.25) {
      vec2 fp = worldM * (waveScale * 0.55);
      float gust = fbm(fp * 0.24 - wDir * u_time * (0.78 + windFactor * 1.1));
      float canopy = fbm(fp * 1.25 + wDir * sin(u_time * 1.6 + gust * 4.2) * 0.65);
      float waveLight = smoothstep(0.44, 0.78, gust * 0.60 + canopy * 0.40);
      float waveDark = smoothstep(0.46, 0.18, gust * 0.68 + canopy * 0.32);

      vec3 sunLeaf = mix(vec3(0.64, 0.86, 0.40), vec3(0.16, 0.36, 0.28), u_night);
      vec3 shadeLeaf = vec3(0.03, 0.11, 0.05);

      acc = over(sunLeaf, forestMask * waveLight * mix(0.28, 0.12, u_night), acc);
      acc = over(shadeLeaf, forestMask * waveDark * mix(0.22, 0.09, u_night), acc);
    }
  }

  // 3. CIENIE CHMUR 3D: działają zawsze od 1. klatki zgodnie z wiatrem
  float cloudCellM = max(110.0, mpp * 360.0);
  float cField = fbm((worldM / cloudCellM) - wDir * u_time * (0.055 + windFactor * 0.042));
  float cShadow = smoothstep(0.44, 0.78, cField) * mix(0.18, 0.34, clamp(u_cloudCover, 0.28, 1.0));
  cShadow *= (1.0 - u_night * 0.72);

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
    console.warn('LivingTerrain shader error:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function buildMaskStyle(tiles: string[], maxzoom: number): maplibregl.StyleSpecification {
  return {
    version: 8,
    sources: {
      openmaptiles: {
        type: 'vector',
        tiles,
        minzoom: 0,
        maxzoom,
      },
    },
    layers: [
      {
        id: 'bg',
        type: 'background',
        paint: { 'background-color': '#000000' },
      },
      {
        id: 'forest-cover',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['in', 'class', 'wood', 'grass', 'farmland'],
        paint: { 'fill-color': '#0000ff', 'fill-opacity': 1 },
      },
      {
        id: 'forest-park',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'park',
        paint: { 'fill-color': '#0000ff', 'fill-opacity': 0.9 },
      },
      {
        id: 'water-fill',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: { 'fill-color': '#ff0000', 'fill-opacity': 1 },
      },
      {
        id: 'roads-major',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary', 'tertiary'],
        paint: { 'line-color': '#000000', 'line-opacity': 0.001, 'line-width': 1 },
      },
      {
        id: 'roads-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['in', 'class', 'minor', 'service'],
        paint: { 'line-color': '#000000', 'line-opacity': 0.001, 'line-width': 1 },
      },
    ],
  };
}

export function LivingTerrainLayer({ map }: { map: google.maps.Map | null }) {
  const maskHostRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [nightMode, setNightMode] = useState(false);
  const [status, setStatus] = useState('Start silnika...');

  const enabledRef = useRef(enabled);
  const nightRef = useRef(nightMode);
  enabledRef.current = enabled;
  nightRef.current = nightMode;

  const weatherRef = useRef<WeatherState>({
    windSpeedKmh: 14,
    windDirDeg: 250,
    cloudCover: 0.45,
  });
  const roadsRef = useRef<RoadPolyline[]>([]);

  // Natywna izolacja dotyku na panelu sterowania (omija globalne nasłuchy lupy na iPadOS)
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const stopNative = (ev: Event) => {
      ev.stopPropagation();
    };
    el.addEventListener('pointerdown', stopNative);
    el.addEventListener('pointerup', stopNative);
    el.addEventListener('touchstart', stopNative);
    el.addEventListener('touchend', stopNative);
    return () => {
      el.removeEventListener('pointerdown', stopNative);
      el.removeEventListener('pointerup', stopNative);
      el.removeEventListener('touchstart', stopNative);
      el.removeEventListener('touchend', stopNative);
    };
  }, []);

  // Gradacja fotograficzna Dzień / Noc na Google Maps
  useEffect(() => {
    if (!map) return;
    const div = map.getDiv();
    if (!div) return;
    div.style.transition = 'filter 0.55s ease';
    div.style.filter =
      enabled && nightMode
        ? 'brightness(0.36) contrast(1.30) saturate(0.68) hue-rotate(192deg)'
        : 'none';
    return () => {
      div.style.filter = 'none';
    };
  }, [map, enabled, nightMode]);

  useEffect(() => {
    if (!map) return;
    const maskHost = maskHostRef.current;
    const glCanvas = glCanvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!maskHost || !glCanvas || !fxCanvas) return;

    let cancelled = false;
    const mapDiv = map.getDiv();
    const fxCtx = fxCanvas.getContext('2d');
    const mask2d = document.createElement('canvas');
    const mask2dCtx = mask2d.getContext('2d');

    let cssW = Math.max(1, window.innerWidth);
    let cssH = Math.max(1, window.innerHeight);
    let anchorLngLat: [number, number] = [16.615, 50.967];
    let maskReady = false;
    let maskMap: maplibregl.Map | null = null;
    let lastMaskCopy = 0;

    // 1. Inicjalizacja WebGL1 (rusza natychmiast — chmury 3D bez czekania na sieć)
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
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              1,
              1,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              new Uint8Array([0, 0, 0, 255])
            );

            uniforms = {
              u_mask: gl.getUniformLocation(program, 'u_mask'),
              u_hasMask: gl.getUniformLocation(program, 'u_hasMask'),
              u_cssRes: gl.getUniformLocation(program, 'u_cssRes'),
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

    const syncCamera = () => {
      if (!maskMap) return;
      const c = map.getCenter();
      const z = map.getZoom();
      if (!c || z === undefined) return;
      maskMap.jumpTo({
        center: [c.lng(), c.lat()],
        zoom: Math.max(0, z - 1),
        bearing: map.getHeading() ?? 0,
        pitch: map.getTilt() ?? 0,
      });
      lastMaskCopy = 0;
    };

    const syncSize = () => {
      const rect = mapDiv.getBoundingClientRect();
      cssW = Math.max(1, Math.floor(rect.width));
      cssH = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      maskHost.style.left = `${rect.left}px`;
      maskHost.style.top = `${rect.top}px`;
      maskHost.style.width = `${cssW}px`;
      maskHost.style.height = `${cssH}px`;
      if (maskMap) {
        maskMap.resize();
        syncCamera();
      }

      mask2d.width = Math.max(2, Math.floor(cssW * 0.5));
      mask2d.height = Math.max(2, Math.floor(cssH * 0.5));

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
    };
    syncSize();
    window.addEventListener('resize', syncSize);

    const extractFeatures = () => {
      if (!maskMap || !maskMap.isStyleLoaded()) return;
      maskReady = true;
      lastMaskCopy = 0;

      const waterCount = maskMap.queryRenderedFeatures(undefined, { layers: ['water-fill'] }).length;
      const forestCount = maskMap.queryRenderedFeatures(undefined, { layers: ['forest-cover', 'forest-park'] }).length;
      const roadFeatures = maskMap.queryRenderedFeatures(undefined, { layers: ['roads-major', 'roads-minor'] });

      const extracted: RoadPolyline[] = [];
      for (let i = 0; i < roadFeatures.length && extracted.length < 90; i++) {
        const f = roadFeatures[i];
        const kind: 'major' | 'minor' = f.layer.id === 'roads-major' ? 'major' : 'minor';
        const geom = f.geometry;
        if (geom.type === 'LineString' && geom.coordinates.length >= 2) {
          extracted.push({
            kind,
            coords: geom.coordinates.map((pt: number[]) => [pt[0], pt[1]] as [number, number]),
          });
        } else if (geom.type === 'MultiLineString') {
          for (const line of geom.coordinates) {
            if (line.length >= 2 && extracted.length < 90) {
              extracted.push({
                kind,
                coords: line.map((pt: number[]) => [pt[0], pt[1]] as [number, number]),
              });
            }
          }
        }
      }
      roadsRef.current = extracted;

      const wKmh = Math.round(weatherRef.current.windSpeedKmh);
      if (!cancelled) {
        setStatus(`💨 ${wKmh} km/h · 🌊 ${waterCount} · 🌲 ${forestCount} · 🛣 ${extracted.length}`);
      }
    };

    // 2. Asynchroniczne pobranie TileJSON OpenFreeMap + inicjalizacja maskMap z czytelną diagnostyką
    async function initVectorMask() {
      try {
        setStatus('Łączę wektory OpenFreeMap...');
        const res = await fetch('https://tiles.openfreemap.org/planet');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const tj = await res.json();
        const tiles: string[] = Array.isArray(tj?.tiles) && tj.tiles.length > 0 ? tj.tiles : [];
        const maxzoom = Number.isFinite(Number(tj?.maxzoom)) ? Number(tj.maxzoom) : 14;
        if (tiles.length === 0) throw new Error('Brak URL kafelków');
        if (cancelled) return;

        const initCenter = map!.getCenter();
        const initZoom = map!.getZoom() ?? 12;

        const m = new maplibregl.Map({
          container: maskHost!,
          style: buildMaskStyle(tiles, maxzoom),
          center: initCenter ? [initCenter.lng(), initCenter.lat()] : [16.615, 50.967],
          zoom: Math.max(0, initZoom - 1),
          bearing: map!.getHeading() ?? 0,
          pitch: map!.getTilt() ?? 0,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
          pixelRatio: 1,
          canvasContextAttributes: { preserveDrawingBuffer: true, antialias: false },
        });
        maskMap = m;

        m.on('error', (ev) => {
          const msg = ev?.error?.message || 'Błąd MapLibre';
          console.warn('LivingTerrain maskMap error:', msg);
          if (!cancelled && !maskReady) setStatus(`Wektory: ${msg.slice(0, 32)}`);
        });
        m.on('load', extractFeatures);
        m.on('idle', extractFeatures);
        m.on('sourcedata', (ev) => {
          if (ev.isSourceLoaded) {
            maskReady = true;
            lastMaskCopy = 0;
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Błąd sieci';
        if (!cancelled) {
          setStatus(`💨 ${Math.round(weatherRef.current.windSpeedKmh)} km/h · Chmury (${msg})`);
        }
      }
    }
    void initVectorMask();

    // 3. Pogoda z Open-Meteo (niezależnie od wektorów)
    let weatherTimer: ReturnType<typeof setTimeout> | null = null;
    let lastWeatherKey = '';
    const fetchWeather = () => {
      if (weatherTimer) clearTimeout(weatherTimer);
      weatherTimer = setTimeout(async () => {
        const c = map.getCenter();
        if (!c) return;
        anchorLngLat = [Math.round(c.lng() * 100) / 100, Math.round(c.lat() * 100) / 100];
        const key = `${c.lat().toFixed(2)},${c.lng().toFixed(2)}`;
        if (key === lastWeatherKey) return;
        lastWeatherKey = key;
        try {
          const res = await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${c.lat().toFixed(4)}&longitude=${c.lng().toFixed(4)}&current=wind_speed_10m,wind_direction_10m,cloud_cover`
          );
          if (!res.ok) return;
          const json = await res.json();
          const cur = json?.current || {};
          weatherRef.current = {
            windSpeedKmh: Number.isFinite(Number(cur.wind_speed_10m)) ? Number(cur.wind_speed_10m) : 14,
            windDirDeg: Number.isFinite(Number(cur.wind_direction_10m)) ? Number(cur.wind_direction_10m) : 250,
            cloudCover: Number.isFinite(Number(cur.cloud_cover)) ? Number(cur.cloud_cover) / 100 : 0.45,
          };
          if (maskReady) {
            extractFeatures();
          } else if (!cancelled) {
            setStatus(`💨 ${Math.round(weatherRef.current.windSpeedKmh)} km/h · Chmury 3D · ładowanie mapy...`);
          }
        } catch {
          // Zachowujemy domyślny wiatr
        }
      }, 250);
    };

    const gListeners = [
      map.addListener('bounds_changed', syncCamera),
      map.addListener('center_changed', syncCamera),
      map.addListener('zoom_changed', syncCamera),
      map.addListener('heading_changed', syncCamera),
      map.addListener('tilt_changed', syncCamera),
      map.addListener('idle', () => {
        syncCamera();
        fetchWeather();
        setTimeout(extractFeatures, 220);
      }),
    ];
    fetchWeather();

    // 4. Pętla 60 FPS: WebGL Shader + ruch na drogach
    let raf = 0;
    const t0 = performance.now();

    const frame = () => {
      const nowMs = performance.now();
      const now = (nowMs - t0) * 0.001;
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

      const zoom = map.getZoom() ?? 12;
      const center = map.getCenter();
      const lat = center ? center.lat() : 50.967;
      const metersPerPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);

      // Bezpieczny transfer maski z MapLibre przez 2D Canvas -> WebGL (100% iPadOS Safari proof)
      if (gl && program && maskTex) {
        let hasMask = 0.0;
        if (maskMap && maskReady && mask2dCtx) {
          const mCanvas = maskMap.getCanvas();
          if (mCanvas && mCanvas.width > 0 && mCanvas.height > 0) {
            if (nowMs - lastMaskCopy > 48) {
              mask2dCtx.drawImage(mCanvas, 0, 0, mask2d.width, mask2d.height);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, maskTex);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask2d);
              lastMaskCopy = nowMs;
            }
            hasMask = 1.0;
          }
        }

        const aPx = maskMap ? maskMap.project(anchorLngLat) : { x: cssW * 0.5, y: cssH * 0.5 };
        const w = weatherRef.current;
        const rad = ((w.windDirDeg + 180) * Math.PI) / 180;

        gl.viewport(0, 0, glCanvas.width, glCanvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        gl.uniform1i(uniforms.u_mask, 0);
        gl.uniform1f(uniforms.u_hasMask, hasMask);
        gl.uniform2f(uniforms.u_cssRes, cssW, cssH);
        gl.uniform2f(uniforms.u_anchorPx, aPx.x, aPx.y);
        gl.uniform1f(uniforms.u_metersPerPx, metersPerPx);
        gl.uniform1f(uniforms.u_time, now);
        gl.uniform2f(uniforms.u_windDir, Math.sin(rad), -Math.cos(rad));
        gl.uniform1f(uniforms.u_windSpeed, w.windSpeedKmh);
        gl.uniform1f(uniforms.u_cloudCover, w.cloudCover);
        gl.uniform1f(uniforms.u_night, isNight ? 1.0 : 0.0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      // Ruch na prawdziwych drogach OSM (Dzień: subtelne punkty, Noc: światła reflektorów)
      if (fxCtx && maskMap && maskReady) {
        const dpr = fxCanvas.width / cssW;
        fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        fxCtx.save();
        fxCtx.scale(dpr, dpr);

        const roads = roadsRef.current;
        if (roads.length > 0 && zoom >= 12) {
          for (let rIdx = 0; rIdx < roads.length; rIdx++) {
            const road = roads[rIdx];
            if (!isNight && zoom < 15 && road.kind !== 'major') continue;

            const pts: Array<{ x: number; y: number }> = [];
            let totalLen = 0;
            for (let i = 0; i < road.coords.length; i++) {
              const p = maskMap.project(road.coords[i]);
              if (pts.length > 0) {
                const prev = pts[pts.length - 1];
                totalLen += Math.hypot(p.x - prev.x, p.y - prev.y);
              }
              pts.push(p);
            }
            if (pts.length < 2 || totalLen < 24) continue;

            if (isNight && road.kind === 'major') {
              fxCtx.strokeStyle = 'rgba(251, 191, 36, 0.22)';
              fxCtx.lineWidth = 3.5;
              fxCtx.beginPath();
              fxCtx.moveTo(pts[0].x, pts[0].y);
              for (let i = 1; i < pts.length; i++) fxCtx.lineTo(pts[i].x, pts[i].y);
              fxCtx.stroke();
            }

            const count = Math.min(isNight ? 5 : 3, Math.max(1, Math.floor(totalLen / (isNight ? 80 : 165))));
            const speedPx = (road.kind === 'major' ? 42 : 22) * Math.max(0.55, (zoom - 11) * 0.35);

            for (let c = 0; c < count; c++) {
              const dir = c % 2 === 0 ? 1 : -1;
              const phase = ((now * speedPx + rIdx * 47 + c * (totalLen / count)) % totalLen + totalLen) % totalLen;
              const targetDist = dir === 1 ? phase : totalLen - phase;

              let accDist = 0;
              for (let i = 1; i < pts.length; i++) {
                const a = pts[i - 1];
                const b = pts[i];
                const seg = Math.hypot(b.x - a.x, b.y - a.y);
                if (accDist + seg >= targetDist && seg > 0.01) {
                  const t = (targetDist - accDist) / seg;
                  const vx = a.x + (b.x - a.x) * t;
                  const vy = a.y + (b.y - a.y) * t;
                  const ux = ((b.x - a.x) / seg) * dir;
                  const uy = ((b.y - a.y) / seg) * dir;

                  if (isNight) {
                    fxCtx.fillStyle = 'rgba(255, 248, 220, 0.96)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + ux * 2.0, vy + uy * 2.0, 2.3, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(244, 63, 94, 0.92)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx - ux * 2.4, vy - uy * 2.4, 1.9, 0, Math.PI * 2);
                    fxCtx.fill();
                  } else {
                    fxCtx.fillStyle = 'rgba(15, 23, 42, 0.52)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + 1.2, vy + 1.2, 2.2, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(255, 255, 255, 0.88)';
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
      cancelled = true;
      cancelAnimationFrame(raf);
      if (weatherTimer) clearTimeout(weatherTimer);
      window.removeEventListener('resize', syncSize);
      gListeners.forEach((l) => google.maps.event.removeListener(l));
      maskMap?.remove();
    };
  }, [map]);

  return (
    <>
      {/* Pełnowymiarowy kontener maski OpenFreeMap (nad tłem <main>, by Safari go nie usypiało) */}
      <div
        ref={maskHostRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: 0,
          top: 0,
          width: '100vw',
          height: '100vh',
          pointerEvents: 'none',
          opacity: 0.002,
          zIndex: 1,
        }}
      />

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

      {/* Panel sterowania z natywną izolacją dotyku (zIndex: 999) */}
      <div
        ref={panelRef}
        style={{
          position: 'fixed',
          top: 62,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 999,
          pointerEvents: 'auto',
          touchAction: 'manipulation',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: '6px 12px',
          borderRadius: 999,
          background: nightMode ? 'rgba(8, 15, 32, 0.92)' : 'rgba(6, 46, 36, 0.90)',
          border: '1px solid rgba(110, 231, 183, 0.50)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 11.5,
          fontFamily: 'system-ui, sans-serif',
          boxShadow: '0 8px 20px rgba(0,0,0,0.34)',
          maxWidth: '94vw',
        }}
      >
        <button
          type="button"
          onClick={() => setEnabled((v) => !v)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '5px 12px',
            background: enabled ? '#10b981' : 'rgba(255,255,255,0.20)',
            color: enabled ? '#022c22' : '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer',
            touchAction: 'manipulation',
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
            padding: '5px 12px',
            background: nightMode ? '#f59e0b' : 'rgba(255,255,255,0.20)',
            color: nightMode ? '#0f172a' : '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer',
            touchAction: 'manipulation',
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
