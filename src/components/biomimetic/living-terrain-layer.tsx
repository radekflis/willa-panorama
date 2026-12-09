'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';

interface RoadPolyline {
  kind: 'major' | 'minor';
  coords: Array<[number, number]>; // [lng, lat]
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

vec4 over(vec3 col, float a, vec4 dst) {
  float ca = clamp(a, 0.0, 1.0);
  return vec4(col * ca + dst.rgb * (1.0 - ca), ca + dst.a * (1.0 - ca));
}

void main() {
  // Tekstura z WebGL canvasu MapLibre ma odwróconą oś Y względem DOM
  vec4 m = texture2D(u_mask, vec2(v_uv.x, 1.0 - v_uv.y));
  float waterMask = m.r;
  float shoreMask = m.g;
  float forestMask = m.b;

  vec2 fragPx = v_uv * u_res;
  float mpp = max(0.15, u_metersPerPx);
  vec2 worldM = (fragPx - u_anchorPx) * mpp;

  float waveScale = 1.0 / max(1.6, mpp * 13.0);
  float windFactor = clamp(u_windSpeed / 20.0, 0.6, 2.2);

  vec2 wDir = normalize(u_windDir + vec2(0.0001, 0.0));
  vec2 crossDir = vec2(-wDir.y, wDir.x);

  vec4 acc = vec4(0.0);

  // 1. WODA: kierunkowe fale i iskrzące refleksy światła na tafli
  if (waterMask > 0.08) {
    vec2 wp = worldM * waveScale;
    float n1 = fbm(wp * 0.30 - wDir * u_time * (0.45 + windFactor * 0.35));
    float w1 = sin(dot(wp, wDir) * 1.25 - u_time * (1.8 + windFactor * 0.9) + n1 * 4.4);
    float w2 = sin(dot(wp, normalize(wDir * 0.70 + crossDir * 0.71)) * 1.95 - u_time * (1.4 + windFactor * 0.7) + n1 * 3.1);
    float w3 = sin(dot(wp, normalize(wDir * 0.62 - crossDir * 0.78)) * 2.85 - u_time * 2.2 + n1 * 2.3);

    float waveH = (w1 * 0.48 + w2 * 0.34 + w3 * 0.18) * 0.5 + 0.5;
    float crest = smoothstep(0.52, 0.94, waveH);
    float sparkle = pow(waveH, 6.5);

    vec3 dayBase = mix(vec3(0.08, 0.38, 0.58), vec3(0.76, 0.93, 0.99), crest);
    dayBase = mix(dayBase, vec3(1.0, 1.0, 1.0), sparkle);
    vec3 nightBase = mix(vec3(0.05, 0.16, 0.34), vec3(0.46, 0.74, 0.98), crest);
    nightBase = mix(nightBase, vec3(0.90, 0.96, 1.0), sparkle);

    vec3 waterCol = mix(dayBase, nightBase, u_night);
    float wAlpha = waterMask * (0.09 + crest * 0.25 + sparkle * mix(0.56, 0.38, u_night));
    acc = over(waterCol, wAlpha, acc);
  }

  // 2. LINIA BRZEGOWA: zapętlone fale rozbijające się o brzeg (piana)
  if (shoreMask > 0.04) {
    vec2 sp = worldM * waveScale;
    float nShore = fbm(sp * 0.70 - wDir * u_time * 0.50);
    float surf1 = sin(shoreMask * 16.0 - u_time * (2.2 + windFactor * 0.7) + nShore * 4.4);
    float surf2 = sin(shoreMask * 10.0 - u_time * (1.5 + windFactor * 0.5) + nShore * 3.2 + 1.8);
    float foamCrest = smoothstep(0.28, 0.88, max(surf1, surf2 * 0.85));
    float kiss = smoothstep(0.48, 0.92, shoreMask) * (0.45 + 0.55 * nShore);

    float foamIntensity = clamp(foamCrest * smoothstep(0.04, 0.32, shoreMask) * 0.88 + kiss * 0.50, 0.0, 1.0);
    // Mocniejsza piana po stronie wody, miękkie wygaszenie na piasku/skale
    float sideFade = mix(0.45, 1.0, smoothstep(0.15, 0.65, waterMask));
    vec3 foamCol = mix(vec3(0.96, 0.99, 1.0), vec3(0.60, 0.80, 0.96), u_night);
    float fAlpha = foamIntensity * sideFade * mix(0.76, 0.44, u_night);
    acc = over(foamCol, fAlpha, acc);
  }

  // 3. LASY I ZIELEŃ: fale podmuchów wiatru płynące po koronach drzew i trawach
  if (forestMask > 0.08 && waterMask < 0.25) {
    vec2 fp = worldM * (waveScale * 0.55);
    float gust = fbm(fp * 0.24 - wDir * u_time * (0.72 + windFactor * 1.05));
    float canopy = fbm(fp * 1.20 + wDir * sin(u_time * 1.55 + gust * 4.0) * 0.60);
    float waveLight = smoothstep(0.45, 0.80, gust * 0.60 + canopy * 0.40);
    float waveDark = smoothstep(0.46, 0.18, gust * 0.68 + canopy * 0.32);

    vec3 sunLeaf = mix(vec3(0.62, 0.84, 0.40), vec3(0.16, 0.36, 0.28), u_night);
    vec3 shadeLeaf = vec3(0.03, 0.11, 0.05);

    acc = over(sunLeaf, forestMask * waveLight * mix(0.26, 0.11, u_night), acc);
    acc = over(shadeLeaf, forestMask * waveDark * mix(0.20, 0.08, u_night), acc);
  }

  // 4. CIENIE CHMUR 3D: płyną zgodnie z realnym wiatrem
  float cloudCellM = max(130.0, mpp * 400.0);
  float cField = fbm((worldM / cloudCellM) - wDir * u_time * (0.048 + windFactor * 0.038));
  float cShadow = smoothstep(0.45, 0.78, cField) * mix(0.16, 0.32, clamp(u_cloudCover, 0.25, 1.0));
  cShadow *= (1.0 - u_night * 0.74);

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

const MASK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    openmaptiles: {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
    },
  },
  layers: [
    {
      id: 'bg',
      type: 'background',
      paint: { 'background-color': '#000000' },
    },
    // Kanał B: lasy, łąki, zadrzewienia, parki
    {
      id: 'forest-cover',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landcover',
      filter: ['in', 'class', 'wood', 'grass', 'farmland'],
      paint: {
        'fill-color': '#0000ff',
        'fill-opacity': 1,
      },
    },
    {
      id: 'forest-park',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'park',
      paint: {
        'fill-color': '#0000ff',
        'fill-opacity': 0.85,
      },
    },
    // Kanał R: woda (jeziora, oceany, rzeki, zbiorniki)
    {
      id: 'water-fill',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'water',
      paint: {
        'fill-color': '#ff0000',
        'fill-opacity': 1,
      },
    },
    // Kanał R+G: linia brzegowa (miękka strefa fal i piany)
    {
      id: 'water-shore',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'water',
      paint: {
        'line-color': '#ffff00',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 13, 14, 17, 26],
        'line-blur': ['interpolate', ['linear'], ['zoom'], 8, 2, 13, 7, 17, 13],
        'line-opacity': 0.92,
      },
    },
    // Niewidoczne drogi do odczytu geometrii przez queryRenderedFeatures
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

export function LivingTerrainLayer({ map }: { map: google.maps.Map | null }) {
  const maskHostRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [nightMode, setNightMode] = useState(false);
  const [status, setStatus] = useState('Inicjalizacja wektorów...');

  const enabledRef = useRef(enabled);
  const nightRef = useRef(nightMode);
  enabledRef.current = enabled;
  nightRef.current = nightMode;

  const weatherRef = useRef<WeatherState>({
    windSpeedKmh: 12,
    windDirDeg: 250,
    cloudCover: 0.45,
  });
  const roadsRef = useRef<RoadPolyline[]>([]);

  // Gradacja fotograficzna Dzień / Noc bezpośrednio na mapie Google
  useEffect(() => {
    if (!map) return;
    const div = map.getDiv();
    if (!div) return;
    div.style.transition = 'filter 0.55s ease';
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
    const maskHost = maskHostRef.current;
    const glCanvas = glCanvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!maskHost || !glCanvas || !fxCanvas) return;

    const mapDiv = map.getDiv();
    const fxCtx = fxCanvas.getContext('2d');

    let cssW = 1;
    let cssH = 1;
    let anchorLngLat: [number, number] = [16.615, 50.967];
    let maskReady = false;

    const initCenter = map.getCenter();
    const initZoom = map.getZoom() ?? 12;

    // Ukryta, idealnie zsynchronizowana mapa wektorowa OpenFreeMap (maska RGB)
    const maskMap = new maplibregl.Map({
      container: maskHost,
      style: MASK_STYLE,
      center: initCenter ? [initCenter.lng(), initCenter.lat()] : [16.615, 50.967],
      zoom: Math.max(0, initZoom - 1),
      bearing: map.getHeading() ?? 0,
      pitch: map.getTilt() ?? 0,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      pixelRatio: 1,
      preserveDrawingBuffer: true,
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: false },
    } as any);

    const syncCamera = () => {
      const c = map.getCenter();
      const z = map.getZoom();
      if (!c || z === undefined) return;
      maskMap.jumpTo({
        center: [c.lng(), c.lat()],
        zoom: Math.max(0, z - 1),
        bearing: map.getHeading() ?? 0,
        pitch: map.getTilt() ?? 0,
      });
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
      maskMap.resize();
      syncCamera();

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

    // Odczyt wektorów dróg i liczników prosto z załadowanych kafelków OpenFreeMap
    const extractFeatures = () => {
      if (!maskMap.isStyleLoaded()) return;
      maskReady = true;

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
      setStatus(`💨 ${wKmh} km/h · 🌊 ${waterCount} · 🌲 ${forestCount} · 🛣 ${extracted.length}`);
    };

    maskMap.on('load', extractFeatures);
    maskMap.on('idle', extractFeatures);

    // Pogoda z Open-Meteo (lekkie, szybkie, bez banów)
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
            windSpeedKmh: Number.isFinite(Number(cur.wind_speed_10m)) ? Number(cur.wind_speed_10m) : 12,
            windDirDeg: Number.isFinite(Number(cur.wind_direction_10m)) ? Number(cur.wind_direction_10m) : 250,
            cloudCover: Number.isFinite(Number(cur.cloud_cover)) ? Number(cur.cloud_cover) / 100 : 0.45,
          };
          extractFeatures();
        } catch {
          // Zachowujemy domyślny wiatr
        }
      }, 300);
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
        setTimeout(extractFeatures, 250);
      }),
    ];
    fetchWeather();

    // Inicjalizacja WebGL1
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

      const zoom = map.getZoom() ?? 12;
      const center = map.getCenter();
      const lat = center ? center.lat() : 50.967;
      const metersPerPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);

      // 1. WebGL Shader z żywą maską z MapLibre
      if (gl && program && maskTex && maskReady) {
        const mCanvas = maskMap.getCanvas();
        if (mCanvas && mCanvas.width > 0 && mCanvas.height > 0) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, maskTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mCanvas);

          const aPx = maskMap.project(anchorLngLat);
          const w = weatherRef.current;
          const rad = ((w.windDirDeg + 180) * Math.PI) / 180;
          const dpr = glCanvas.width / cssW;

          gl.viewport(0, 0, glCanvas.width, glCanvas.height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.useProgram(program);

          gl.uniform1i(uniforms.u_mask, 0);
          gl.uniform2f(uniforms.u_res, glCanvas.width, glCanvas.height);
          gl.uniform2f(uniforms.u_anchorPx, aPx.x * dpr, aPx.y * dpr);
          gl.uniform1f(uniforms.u_metersPerPx, metersPerPx / dpr);
          gl.uniform1f(uniforms.u_time, now);
          gl.uniform2f(uniforms.u_windDir, Math.sin(rad), -Math.cos(rad));
          gl.uniform1f(uniforms.u_windSpeed, w.windSpeedKmh);
          gl.uniform1f(uniforms.u_cloudCover, w.cloudCover);
          gl.uniform1f(uniforms.u_night, isNight ? 1.0 : 0.0);

          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
      }

      // 2. Ruch na prawdziwych drogach OSM (Dzień: subtelne punkty, Noc: światła reflektorów)
      if (fxCtx && maskReady) {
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
              fxCtx.strokeStyle = 'rgba(251, 191, 36, 0.18)';
              fxCtx.lineWidth = 3.2;
              fxCtx.beginPath();
              fxCtx.moveTo(pts[0].x, pts[0].y);
              for (let i = 1; i < pts.length; i++) fxCtx.lineTo(pts[i].x, pts[i].y);
              fxCtx.stroke();
            }

            const count = Math.min(isNight ? 5 : 3, Math.max(1, Math.floor(totalLen / (isNight ? 85 : 170))));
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
                    fxCtx.arc(vx + ux * 2.0, vy + uy * 2.0, 2.2, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(244, 63, 94, 0.92)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx - ux * 2.4, vy - uy * 2.4, 1.8, 0, Math.PI * 2);
                    fxCtx.fill();
                  } else {
                    fxCtx.fillStyle = 'rgba(15, 23, 42, 0.50)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + 1.2, vy + 1.2, 2.1, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx, vy, 1.7, 0, Math.PI * 2);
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
      if (weatherTimer) clearTimeout(weatherTimer);
      window.removeEventListener('resize', syncSize);
      gListeners.forEach((l) => google.maps.event.removeListener(l));
      maskMap.remove();
    };
  }, [map]);

  const stopBubble = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <>
      {/* Niewidzialny generator maski wektorowej OpenFreeMap (poniżej mapy, nie blokuje dotyku) */}
      <div
        ref={maskHostRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          pointerEvents: 'none',
          opacity: 0.001,
          zIndex: -1,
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

      {/* Panel sterowania nad warstwą lupy (zIndex: 70 + izolacja dotyku iPadOS) */}
      <div
        onPointerDown={stopBubble}
        onPointerUp={stopBubble}
        onTouchStart={stopBubble}
        onTouchEnd={stopBubble}
        style={{
          position: 'fixed',
          top: 62,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 70,
          pointerEvents: 'auto',
          touchAction: 'manipulation',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: '6px 12px',
          borderRadius: 999,
          background: nightMode ? 'rgba(8, 15, 32, 0.90)' : 'rgba(6, 46, 36, 0.88)',
          border: '1px solid rgba(110, 231, 183, 0.45)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 11.5,
          fontFamily: 'system-ui, sans-serif',
          boxShadow: '0 8px 20px rgba(0,0,0,0.32)',
          maxWidth: '94vw',
        }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setEnabled((v) => !v);
          }}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '4px 11px',
            background: enabled ? '#10b981' : 'rgba(255,255,255,0.18)',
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
          onClick={(e) => {
            e.stopPropagation();
            setNightMode((v) => !v);
          }}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '4px 11px',
            background: nightMode ? '#f59e0b' : 'rgba(255,255,255,0.18)',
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
