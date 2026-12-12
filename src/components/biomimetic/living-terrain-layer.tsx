'use client';

import React, { useEffect, useRef, useState } from 'react';

type Pt = [number, number]; // [lat, lng]
type GenieMode = 'drone' | 'walk' | 'whatif';

interface TerrainPayload {
  ok: boolean;
  error?: string;
  waterPolygons: Pt[][][];
  forestPolygons: Pt[][];
  sandPolygons: Pt[][];
  roads: Array<{ kind: 'major' | 'minor'; points: Pt[] }>;
  weather: {
    windSpeedKmh: number;
    windDirDeg: number;
    cloudCover: number;
    precipitation: number;
  };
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

float sampleLandRing(vec2 uv, vec2 pxStep, float radPx) {
  float land = 0.0;
  float d = radPx * 0.7071;
  land += step(texture2D(u_mask, clamp(uv + vec2(radPx, 0.0) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(-radPx, 0.0) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(0.0, radPx) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(0.0, -radPx) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(d, d) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(-d, d) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(d, -d) * pxStep, 0.0, 1.0)).r, 0.25);
  land += step(texture2D(u_mask, clamp(uv + vec2(-d, -d) * pxStep, 0.0, 1.0)).r, 0.25);
  return land * 0.125;
}

void main() {
  vec2 fragCss = v_uv * u_cssRes;
  vec2 pxStep = 1.0 / max(u_cssRes, vec2(1.0));
  float mpp = max(0.12, u_metersPerPx);
  vec2 worldM = (fragCss - u_anchorPx) * mpp;

  float waveScale = 1.0 / max(1.3, mpp * 11.0);
  float windFactor = clamp(u_windSpeed / 16.0, 0.65, 2.3);

  vec2 wDir = normalize(u_windDir + vec2(0.0001, 0.0));
  vec2 crossDir = vec2(-wDir.y, wDir.x);

  vec4 acc = vec4(0.0);

  if (u_hasMask > 0.5) {
    vec4 m = texture2D(u_mask, v_uv);
    float waterMask = m.r;
    float sandMask = m.g;
    float forestMask = m.b;

    if (waterMask > 0.20) {
      vec2 wp = worldM * waveScale;
      float n1 = fbm(wp * 0.30 - wDir * u_time * (0.48 + windFactor * 0.35));
      float w1 = sin(dot(wp, wDir) * 1.30 - u_time * (1.9 + windFactor * 0.9) + n1 * 4.4);
      float w2 = sin(dot(wp, normalize(wDir * 0.70 + crossDir * 0.71)) * 2.05 - u_time * (1.5 + windFactor * 0.7) + n1 * 3.1);
      float w3 = sin(dot(wp, normalize(wDir * 0.62 - crossDir * 0.78)) * 2.95 - u_time * 2.3 + n1 * 2.3);

      float waveH = (w1 * 0.48 + w2 * 0.34 + w3 * 0.18) * 0.5 + 0.5;
      float crest = smoothstep(0.50, 0.93, waveH);
      float sparkle = pow(waveH, 6.0);

      vec3 dayWater = mix(vec3(0.06, 0.42, 0.64), vec3(0.80, 0.95, 1.0), crest);
      dayWater = mix(dayWater, vec3(1.0, 1.0, 1.0), sparkle);
      vec3 nightWater = mix(vec3(0.05, 0.17, 0.36), vec3(0.50, 0.78, 1.0), crest);
      nightWater = mix(nightWater, vec3(0.94, 0.98, 1.0), sparkle);

      vec3 waterCol = mix(dayWater, nightWater, u_night);
      float wAlpha = waterMask * (0.10 + crest * 0.28 + sparkle * mix(0.62, 0.42, u_night));
      acc = over(waterCol, wAlpha, acc);

      float landNear = sampleLandRing(v_uv, pxStep, 7.0);
      float landFar = sampleLandRing(v_uv, pxStep, 20.0);
      float shoreZone = clamp(landNear * 1.2 + landFar * 0.85, 0.0, 1.0);

      if (shoreZone > 0.04) {
        float nShore = fbm(wp * 0.80 - wDir * u_time * 0.55);
        float surf1 = sin(shoreZone * 15.0 - u_time * (2.4 + windFactor * 0.7) + nShore * 4.2);
        float surf2 = sin(shoreZone * 9.0 - u_time * (1.6 + windFactor * 0.5) + nShore * 3.0 + 1.8);
        float foamCrest = smoothstep(0.20, 0.85, max(surf1, surf2 * 0.85));
        float edgeKiss = smoothstep(0.22, 0.75, landNear) * (0.52 + 0.48 * nShore);

        float foam = clamp(foamCrest * smoothstep(0.04, 0.28, shoreZone) * 0.94 + edgeKiss * 0.72, 0.0, 1.0);
        vec3 foamCol = mix(vec3(0.98, 0.99, 1.0), vec3(0.64, 0.84, 1.0), u_night);
        acc = over(foamCol, foam * mix(0.86, 0.50, u_night), acc);
      }
    }

    if (forestMask > 0.15 && waterMask < 0.25) {
      vec2 fp = worldM * (waveScale * 0.55);
      float gust = fbm(fp * 0.24 - wDir * u_time * (0.82 + windFactor * 1.1));
      float canopy = fbm(fp * 1.25 + wDir * sin(u_time * 1.65 + gust * 4.2) * 0.65);
      float waveLight = smoothstep(0.44, 0.78, gust * 0.60 + canopy * 0.40);
      float waveDark = smoothstep(0.46, 0.18, gust * 0.68 + canopy * 0.32);

      vec3 sunLeaf = mix(vec3(0.64, 0.86, 0.40), vec3(0.16, 0.36, 0.28), u_night);
      vec3 shadeLeaf = vec3(0.03, 0.11, 0.05);

      acc = over(sunLeaf, forestMask * waveLight * mix(0.28, 0.12, u_night), acc);
      acc = over(shadeLeaf, forestMask * waveDark * mix(0.22, 0.09, u_night), acc);
    }

    if (sandMask > 0.15 && waterMask < 0.25) {
      vec2 dp = worldM * (waveScale * 0.45);
      float drift = fbm(vec2(dot(dp, wDir) * 0.25 - u_time * 1.35, dot(dp, crossDir) * 1.2));
      float wisp = smoothstep(0.54, 0.86, drift);
      vec3 sandCol = mix(vec3(0.95, 0.86, 0.68), vec3(0.42, 0.38, 0.32), u_night);
      acc = over(sandCol, sandMask * wisp * mix(0.28, 0.10, u_night), acc);
    }
  }

  float cloudCellM = max(120.0, mpp * 380.0);
  float cField = fbm((worldM / cloudCellM) - wDir * u_time * (0.052 + windFactor * 0.04));
  float cShadow = smoothstep(0.46, 0.80, cField) * mix(0.15, 0.28, clamp(u_cloudCover, 0.25, 1.0));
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
    console.warn('LivingTerrain shader error:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function compassDirection(deg: number): string {
  const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function buildGeniePrompt(
  mode: GenieMode,
  coords: { lat: number; lng: number; zoom: number },
  weather: TerrainPayload['weather'],
  isNight: boolean
): string {
  const windKmh = Math.round(weather.windSpeedKmh);
  const windFrom = compassDirection(weather.windDirDeg);
  const skyDesc =
    weather.cloudCover > 0.7
      ? 'soft overcast daylight with diffused shadows'
      : weather.cloudCover > 0.35
      ? 'crisp natural sunlight with drifting cloud shadows across the landscape'
      : 'clear crisp natural sunlight with sharp reflections';
  const lighting = isNight
    ? 'twilight blue-hour transitioning to night, warm distant village and road lights reflecting gently on water'
    : skyDesc;

  const baseGrounding =
    `Photorealistic real-world aerial environment strictly grounded in the reference satellite image ` +
    `(location ${coords.lat.toFixed(4)}N, ${coords.lng.toFixed(4)}E). ` +
    `Preserve exact shoreline geometry, water bodies, embankments, roads, buildings, and tree lines from the reference image without inventing fantasy structures. ` +
    `Lighting: ${lighting}. ` +
    `Live physics: steady ${windKmh} km/h breeze blowing from the ${windFrom}, creating fine directional ripples and gentle shoreline waves lapping against the bank, subtle swaying of tree canopies and tall grass.`;

  if (mode === 'drone') {
    return (
      `${baseGrounding} ` +
      `Camera: smooth, stabilized cinematic drone flight starting from the exact 45-degree oblique perspective of the reference image, allowing slow forward glide and gentle banking over the water and shoreline. ` +
      `Ambient audio: realistic outdoor breeze, soft lapping water against the shore, distant rustling leaves, no music.`
    );
  }

  if (mode === 'walk') {
    return (
      `${baseGrounding} ` +
      `Camera: smooth first-person human eye-level exploration starting on the shoreline path visible in the reference image, walking freely along the embankment and trees with natural depth, gravel texture, and realistic water reflections. ` +
      `Ambient audio: footsteps on natural ground, wind in the trees, gentle waves lapping nearby, distant birds, no music.`
    );
  }

  return (
    `${baseGrounding} ` +
    `Camera: stabilized low-altitude inspection drone for real-estate and land-investment scouting. ` +
    `Keep the terrain hyper-realistic and physically consistent so the viewer can interactively test live weather shifts, golden-hour sun angles, and subtle modern architectural or solar energy additions along the land parcel. ` +
    `Ambient audio: natural outdoor wind and subtle water ambience, no music.`
  );
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback poniżej dla Safari iPadOS
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function LivingTerrainLayer({
  map,
  onCleanCaptureChange,
}: {
  map: google.maps.Map | null;
  onCleanCaptureChange?: (clean: boolean) => void;
}) {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const cleanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Domyślnie OFF, aby czysty satelita Google był gotowy do pracy i zrzutów pod Genie
  const [enabled, setEnabled] = useState(false);
  const [nightMode, setNightMode] = useState(false);
  const [status, setStatus] = useState('Satelita · Open-Meteo');
  const [genieOpen, setGenieOpen] = useState(false);
  const [genieMode, setGenieMode] = useState<GenieMode>('drone');
  const [cleanCapture, setCleanCapture] = useState(false);
  const [copied, setCopied] = useState(false);
  const [viewCoords, setViewCoords] = useState({ lat: 50.967, lng: 16.615, zoom: 16 });
  const [liveWeather, setLiveWeather] = useState<TerrainPayload['weather']>({
    windSpeedKmh: 12,
    windDirDeg: 250,
    cloudCover: 0.45,
    precipitation: 0,
  });

  const enabledRef = useRef(enabled);
  const nightRef = useRef(nightMode);
  enabledRef.current = enabled;
  nightRef.current = nightMode;

  const dataRef = useRef<TerrainPayload>({
    ok: false,
    waterPolygons: [],
    forestPolygons: [],
    sandPolygons: [],
    roads: [],
    weather: { windSpeedKmh: 12, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 },
  });

  // Natywna izolacja dotyku na pasku sterowania (Safari iPadOS)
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
  }, [cleanCapture]);

  // Natywna izolacja dotyku w modalu Portal Genie
  useEffect(() => {
    const el = modalRef.current;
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
  }, [genieOpen, cleanCapture]);

  useEffect(() => {
    return () => {
      if (cleanTimerRef.current) clearTimeout(cleanTimerRef.current);
      onCleanCaptureChange?.(false);
    };
  }, [onCleanCaptureChange]);

  // Fotograficzna gradacja Dzień / Noc na Google Maps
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
    const glCanvas = glCanvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!glCanvas || !fxCanvas) return;

    let cancelled = false;
    const mapDiv = map.getDiv();
    const fxCtx = fxCanvas.getContext('2d');
    const maskCanvas = document.createElement('canvas');
    const maskCtx = maskCanvas.getContext('2d');

    let cssW = Math.max(1, window.innerWidth);
    let cssH = Math.max(1, window.innerHeight);
    let maskDirty = true;
    let hasMask = false;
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
    let fetchTimer: ReturnType<typeof setTimeout> | null = null;
    let lastKey = '';

    const scheduleFetch = () => {
      if (fetchTimer) clearTimeout(fetchTimer);
      fetchTimer = setTimeout(async () => {
        const bounds = map.getBounds();
        const zoom = map.getZoom() ?? 12;
        if (!bounds) return;

        const c = bounds.getCenter();
        if (!cancelled) {
          setViewCoords({ lat: c.lat(), lng: c.lng(), zoom });
        }

        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        const key = `${sw.lat().toFixed(3)},${sw.lng().toFixed(3)},${ne.lat().toFixed(3)},${ne.lng().toFixed(3)},${Math.round(zoom)}`;
        if (key === lastKey && dataRef.current.ok) return;

        anchorLatLng = new google.maps.LatLng(
          Math.round(c.lat() * 100) / 100,
          Math.round(c.lng() * 100) / 100
        );

        fetchAbort?.abort();
        fetchAbort = new AbortController();

        try {
          const res = await fetch('/api/sprytolupa/terrain-vectors', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: fetchAbort.signal,
            body: JSON.stringify({
              south: sw.lat(),
              west: sw.lng(),
              north: ne.lat(),
              east: ne.lng(),
              zoom,
            }),
          });
          if (!res.ok) throw new Error(`API ${res.status}`);
          const payload = (await res.json()) as TerrainPayload;
          if (cancelled || fetchAbort.signal.aborted) return;

          dataRef.current = payload;
          setLiveWeather(payload.weather);
          hasMask = payload.ok;
          maskDirty = true;
          if (payload.ok) lastKey = key;

          const wKmh = Math.round(payload.weather.windSpeedKmh);
          setStatus(
            payload.ok
              ? `💨 ${wKmh} km/h · 🌊 ${payload.waterPolygons.length} · 🌲 ${payload.forestPolygons.length}`
              : `💨 ${wKmh} km/h`
          );
        } catch (err) {
          if (fetchAbort?.signal.aborted || cancelled) return;
          const msg = err instanceof Error ? err.message : 'sieć';
          setStatus(`Open-Meteo · ${msg}`);
        }
      }, 280);
    };

    const gListeners = [
      map.addListener('bounds_changed', () => {
        maskDirty = true;
      }),
      map.addListener('center_changed', () => {
        maskDirty = true;
      }),
      map.addListener('zoom_changed', () => {
        maskDirty = true;
      }),
      map.addListener('idle', () => {
        maskDirty = true;
        scheduleFetch();
      }),
    ];
    scheduleFetch();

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

      const { waterPolygons, forestPolygons, sandPolygons } = dataRef.current;

      if (forestPolygons.length > 0) {
        maskCtx.fillStyle = 'rgb(0, 0, 255)';
        for (const poly of forestPolygons) {
          maskCtx.beginPath();
          for (let i = 0; i < poly.length; i++) {
            const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(poly[i][0], poly[i][1]));
            if (!px) continue;
            if (i === 0) maskCtx.moveTo(px.x * sx, px.y * sy);
            else maskCtx.lineTo(px.x * sx, px.y * sy);
          }
          maskCtx.closePath();
          maskCtx.fill();
        }
      }

      if (sandPolygons.length > 0) {
        maskCtx.fillStyle = 'rgb(0, 255, 0)';
        for (const poly of sandPolygons) {
          maskCtx.beginPath();
          for (let i = 0; i < poly.length; i++) {
            const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(poly[i][0], poly[i][1]));
            if (!px) continue;
            if (i === 0) maskCtx.moveTo(px.x * sx, px.y * sy);
            else maskCtx.lineTo(px.x * sx, px.y * sy);
          }
          maskCtx.closePath();
          maskCtx.fill();
        }
      }

      if (waterPolygons.length > 0) {
        maskCtx.fillStyle = 'rgb(255, 0, 0)';
        maskCtx.strokeStyle = 'rgb(255, 0, 0)';
        maskCtx.lineWidth = 1.6;
        for (const rings of waterPolygons) {
          maskCtx.beginPath();
          for (const ring of rings) {
            for (let i = 0; i < ring.length; i++) {
              const px = proj.fromLatLngToContainerPixel(new google.maps.LatLng(ring[i][0], ring[i][1]));
              if (!px) continue;
              if (i === 0) maskCtx.moveTo(px.x * sx, px.y * sy);
              else maskCtx.lineTo(px.x * sx, px.y * sy);
            }
            maskCtx.closePath();
          }
          maskCtx.fill('evenodd');
          maskCtx.stroke();
        }
      }

      gl.activeTexture(gl.TEXTURE0);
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

      if (maskDirty && proj && hasMask) {
        redrawMask();
      }

      if (gl && program && maskTex) {
        const aPx = proj ? proj.fromLatLngToContainerPixel(anchorLatLng) : null;
        const w = dataRef.current.weather;
        const rad = ((w.windDirDeg + 180) * Math.PI) / 180;

        gl.viewport(0, 0, glCanvas.width, glCanvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        gl.uniform1i(uniforms.u_mask, 0);
        gl.uniform1f(uniforms.u_hasMask, hasMask ? 1.0 : 0.0);
        gl.uniform2f(uniforms.u_cssRes, cssW, cssH);
        gl.uniform2f(uniforms.u_anchorPx, aPx ? aPx.x : cssW * 0.5, aPx ? aPx.y : cssH * 0.5);
        gl.uniform1f(uniforms.u_metersPerPx, metersPerPx);
        gl.uniform1f(uniforms.u_time, now);
        gl.uniform2f(uniforms.u_windDir, Math.sin(rad), -Math.cos(rad));
        gl.uniform1f(uniforms.u_windSpeed, w.windSpeedKmh);
        gl.uniform1f(uniforms.u_cloudCover, w.cloudCover);
        gl.uniform1f(uniforms.u_night, isNight ? 1.0 : 0.0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      if (fxCtx && proj && hasMask) {
        const dpr = fxCanvas.width / cssW;
        fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        fxCtx.save();
        fxCtx.scale(dpr, dpr);

        const roads = dataRef.current.roads;
        if (roads.length > 0 && zoom >= 12 && isNight) {
          for (let rIdx = 0; rIdx < roads.length; rIdx++) {
            const road = roads[rIdx];
            const pts: Array<{ x: number; y: number }> = [];
            let totalLen = 0;
            for (let i = 0; i < road.points.length; i++) {
              const p = proj.fromLatLngToContainerPixel(
                new google.maps.LatLng(road.points[i][0], road.points[i][1])
              );
              if (!p) continue;
              if (pts.length > 0) {
                const prev = pts[pts.length - 1];
                totalLen += Math.hypot(p.x - prev.x, p.y - prev.y);
              }
              pts.push({ x: p.x, y: p.y });
            }
            if (pts.length < 2 || totalLen < 24) continue;

            if (road.kind === 'major') {
              fxCtx.strokeStyle = 'rgba(251, 191, 36, 0.22)';
              fxCtx.lineWidth = 3.5;
              fxCtx.beginPath();
              fxCtx.moveTo(pts[0].x, pts[0].y);
              for (let i = 1; i < pts.length; i++) fxCtx.lineTo(pts[i].x, pts[i].y);
              fxCtx.stroke();
            }

            const count = Math.min(5, Math.max(1, Math.floor(totalLen / 85)));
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

                  fxCtx.fillStyle = 'rgba(255, 248, 220, 0.96)';
                  fxCtx.beginPath();
                  fxCtx.arc(vx + ux * 2.0, vy + uy * 2.0, 2.3, 0, Math.PI * 2);
                  fxCtx.fill();

                  fxCtx.fillStyle = 'rgba(244, 63, 94, 0.92)';
                  fxCtx.beginPath();
                  fxCtx.arc(vx - ux * 2.4, vy - uy * 2.4, 1.9, 0, Math.PI * 2);
                  fxCtx.fill();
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
      if (fetchTimer) clearTimeout(fetchTimer);
      fetchAbort?.abort();
      window.removeEventListener('resize', syncSize);
      gListeners.forEach((l) => google.maps.event.removeListener(l));
      overlay.setMap(null);
    };
  }, [map]);

  const geniePrompt = buildGeniePrompt(genieMode, viewCoords, liveWeather, nightMode);

  const triggerCleanFrame = () => {
    if (map) {
      map.setTilt(45);
      const z = map.getZoom() ?? 12;
      if (z < 16) map.setZoom(16);
    }
    setEnabled(false);
    setCleanCapture(true);
    onCleanCaptureChange?.(true);
    if (cleanTimerRef.current) clearTimeout(cleanTimerRef.current);
    cleanTimerRef.current = setTimeout(() => {
      setCleanCapture(false);
      onCleanCaptureChange?.(false);
    }, 6000);
  };

  const handleCopyPrompt = async () => {
    const ok = await copyTextSafe(geniePrompt);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    }
  };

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

      {!cleanCapture && (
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
            gap: 6,
            padding: '5px 10px',
            borderRadius: 999,
            background: nightMode ? 'rgba(8, 15, 32, 0.92)' : 'rgba(6, 46, 36, 0.90)',
            border: '1px solid rgba(110, 231, 183, 0.50)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            color: '#ecfdf5',
            fontSize: 11.5,
            fontFamily: 'system-ui, sans-serif',
            boxShadow: '0 8px 20px rgba(0,0,0,0.34)',
            maxWidth: '96vw',
          }}
        >
          <button
            type="button"
            onClick={() => setGenieOpen((v) => !v)}
            style={{
              border: 0,
              borderRadius: 999,
              padding: '5px 12px',
              background: genieOpen
                ? 'linear-gradient(135deg, #34d399, #38bdf8)'
                : 'linear-gradient(135deg, #10b981, #0284c7)',
              color: '#022c22',
              fontWeight: 800,
              fontSize: 11,
              cursor: 'pointer',
              touchAction: 'manipulation',
            }}
          >
            🌀 Portal Genie
          </button>

          <button
            type="button"
            onClick={() => setEnabled((v) => !v)}
            style={{
              border: 0,
              borderRadius: 999,
              padding: '5px 10px',
              background: enabled ? '#10b981' : 'rgba(255,255,255,0.16)',
              color: enabled ? '#022c22' : '#fff',
              fontWeight: 700,
              fontSize: 11,
              cursor: 'pointer',
              touchAction: 'manipulation',
            }}
          >
            Shader: {enabled ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={() => setNightMode((v) => !v)}
            style={{
              border: 0,
              borderRadius: 999,
              padding: '5px 10px',
              background: nightMode ? '#f59e0b' : 'rgba(255,255,255,0.16)',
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
      )}

      {!cleanCapture && genieOpen && (
        <div
          ref={modalRef}
          style={{
            position: 'fixed',
            bottom: 66,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            width: 'min(520px, calc(100vw - 24px))',
            maxHeight: '68dvh',
            overflowY: 'auto',
            padding: 14,
            borderRadius: 16,
            background: 'rgba(5, 24, 20, 0.94)',
            border: '1px solid rgba(52, 211, 153, 0.45)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            color: '#ecfdf5',
            fontFamily: 'system-ui, sans-serif',
            boxShadow: '0 16px 40px rgba(0,0,0,0.52)',
            touchAction: 'pan-y',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: '#6ee7b7' }}>
                🌀 Portal Genie · Test kadru terenu
              </div>
              <div style={{ fontSize: 11, color: '#a7f3d0', opacity: 0.9 }}>
                {viewCoords.lat.toFixed(4)}°N, {viewCoords.lng.toFixed(4)}°E · Wiatr {Math.round(liveWeather.windSpeedKmh)} km/h ({compassDirection(liveWeather.windDirDeg)})
              </div>
            </div>
            <button
              type="button"
              onClick={() => setGenieOpen(false)}
              style={{
                border: '1px solid rgba(255,255,255,0.2)',
                borderRadius: 999,
                padding: '4px 10px',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              Zamknij
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {(
              [
                ['drone', '🚁 Lot dronem (45°)'],
                ['walk', '🚶 Spacer 1. os.'],
                ['whatif', '⚡ Co by było gdyby'],
              ] as Array<[GenieMode, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setGenieMode(id)}
                style={{
                  border: '1px solid rgba(110, 231, 183, 0.35)',
                  borderRadius: 999,
                  padding: '5px 10px',
                  background: genieMode === id ? '#10b981' : 'rgba(255,255,255,0.08)',
                  color: genieMode === id ? '#022c22' : '#d1fae5',
                  fontWeight: 700,
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <button
              type="button"
              onClick={triggerCleanFrame}
              style={{
                flex: '1 1 200px',
                border: 0,
                borderRadius: 10,
                padding: '9px 12px',
                background: 'linear-gradient(135deg, #0ea5e9, #10b981)',
                color: '#022c22',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              1. Czysty kadr 45° (ukryj UI na 6s)
            </button>

            <button
              type="button"
              onClick={handleCopyPrompt}
              style={{
                flex: '1 1 160px',
                border: '1px solid rgba(110, 231, 183, 0.5)',
                borderRadius: 10,
                padding: '9px 12px',
                background: copied ? '#10b981' : 'rgba(16, 185, 129, 0.18)',
                color: copied ? '#022c22' : '#ecfdf5',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {copied ? '✓ Skopiowano prompt!' : '2. Kopiuj prompt do Genie'}
            </button>
          </div>

          <textarea
            readOnly
            value={geniePrompt}
            rows={5}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              borderRadius: 10,
              border: '1px solid rgba(110, 231, 183, 0.25)',
              background: 'rgba(0, 0, 0, 0.35)',
              color: '#d1fae5',
              fontSize: 11,
              lineHeight: 1.4,
              padding: 8,
              resize: 'none',
              userSelect: 'text',
              WebkitUserSelect: 'text',
            }}
          />

          <div style={{ marginTop: 8, fontSize: 10.5, color: '#99f6e4', lineHeight: 1.4 }}>
            Jak przetestować: najedź na brzeg Jeziora Mietkowskiego → kliknij <strong>1. Czysty kadr 45°</strong> i zrób zrzut ekranu na iPadzie (bez pasków) → kliknij <strong>2. Kopiuj prompt</strong> → wrzuć zrzut i prompt do <strong>Project Genie (Genie 4)</strong>.
          </div>
        </div>
      )}
    </>
  );
}
