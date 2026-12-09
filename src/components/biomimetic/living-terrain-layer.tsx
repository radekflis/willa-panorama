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
    p = rot * p * 2.03 + vec2(17.3, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec4 m = texture2D(u_mask, v_uv);
  float waterMask = m.r;
  float shoreMask = m.g;
  float forestMask = m.b;

  vec2 fragPx = v_uv * u_res;
  vec2 worldM = (fragPx - u_anchorPx) * max(0.25, u_metersPerPx);
  float windFactor = clamp(u_windSpeed / 30.0, 0.25, 1.8);

  vec2 wDir = normalize(u_windDir + vec2(0.0001, 0.0));
  vec2 crossDir = vec2(-wDir.y, wDir.x);

  vec3 outColor = vec3(0.0);
  float outAlpha = 0.0;

  // 1. WODA: kierunkowe mikro-fale i refleksy światła (bez zakrywania satelity)
  if (waterMask > 0.05) {
    float n1 = fbm(worldM * 0.022 - wDir * u_time * (0.45 + windFactor * 0.5));
    float w1 = sin(dot(worldM, wDir) * 0.14 - u_time * (1.4 + windFactor) + n1 * 4.2);
    float w2 = sin(dot(worldM, crossDir * 0.65 + wDir * 0.75) * 0.23 - u_time * (1.1 + windFactor * 0.7) + n1 * 3.1);
    float crest = clamp((w1 * 0.55 + w2 * 0.45) * 0.5 + 0.5, 0.0, 1.0);
    float glint = pow(crest, 5.0);

    vec3 dayWaterTint = mix(vec3(0.18, 0.58, 0.74), vec3(0.95, 0.99, 1.0), glint);
    vec3 nightWaterTint = mix(vec3(0.08, 0.24, 0.46), vec3(0.68, 0.85, 1.0), glint);
    vec3 waterCol = mix(dayWaterTint, nightWaterTint, u_night);

    float wAlpha = waterMask * (0.06 + glint * mix(0.36, 0.28, u_night));
    outColor += waterCol * wAlpha;
    outAlpha = max(outAlpha, wAlpha);
  }

  // 2. LINIA BRZEGOWA: zapętlone fale rozbijające się o plażę / skały (piana)
  if (shoreMask > 0.04) {
    float nShore = fbm(worldM * 0.055 - wDir * u_time * 0.35);
    float surfWave = sin(shoreMask * 14.0 - u_time * (1.6 + windFactor * 0.9) + nShore * 4.8);
    float surfPeak = smoothstep(0.42, 0.94, surfWave);
    float band = smoothstep(0.05, 0.45, shoreMask) * (1.0 - smoothstep(0.82, 1.0, shoreMask));
    float edgeKiss = smoothstep(0.65, 0.98, shoreMask) * (0.45 + 0.55 * nShore);

    float foamStrength = clamp(surfPeak * band * 0.78 + edgeKiss * 0.32, 0.0, 1.0);
    vec3 foamCol = mix(vec3(0.94, 0.98, 1.0), vec3(0.55, 0.74, 0.92), u_night);
    float fAlpha = foamStrength * mix(0.62, 0.34, u_night);

    outColor = mix(outColor, foamCol * fAlpha, clamp(fAlpha * 1.4, 0.0, 1.0));
    outAlpha = max(outAlpha, fAlpha);
  }

  // 3. LASY: organiczne podmuchy wiatru przesuwające się po koronach drzew
  if (forestMask > 0.06) {
    float gust = fbm(worldM * 0.015 - wDir * u_time * (0.9 + windFactor * 1.6));
    float canopy = fbm(worldM * 0.085 + wDir * sin(u_time * 1.25) * 0.9);
    float shimmer = smoothstep(0.45, 0.85, gust * 0.65 + canopy * 0.35);

    vec3 leafCol = mix(vec3(0.48, 0.72, 0.36), vec3(0.12, 0.24, 0.20), u_night);
    float lAlpha = forestMask * shimmer * mix(0.18, 0.08, u_night);
    outColor += leafCol * lAlpha;
    outAlpha = max(outAlpha, lAlpha);
  }

  // 4. CIENIE CHMUR: płyną nad terenem zgodnie z realnym wiatrem (głębia 3D)
  float cloudField = fbm(worldM * 0.0014 - wDir * u_time * (0.35 + windFactor * 0.75));
  float cloudShadow = smoothstep(0.44, 0.80, cloudField) * mix(0.14, 0.30, clamp(u_cloudCover, 0.15, 1.0));
  cloudShadow *= (1.0 - u_night * 0.72);

  if (cloudShadow > 0.005) {
    vec3 shadowCol = vec3(0.02, 0.05, 0.11);
    outColor = mix(outColor, shadowCol * cloudShadow, cloudShadow * 0.65);
    outAlpha = clamp(outAlpha + cloudShadow * 0.55, 0.0, 0.85);
  }

  gl_FragColor = vec4(outColor, outAlpha);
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
  const [status, setStatus] = useState('Synchronizacja terenu...');

  const enabledRef = useRef(enabled);
  const nightRef = useRef(nightMode);
  enabledRef.current = enabled;
  nightRef.current = nightMode;

  const vectorsRef = useRef<TerrainVectors>({
    waterPolygons: [],
    shoreLines: [],
    forestPolygons: [],
    roads: [],
    weather: { windSpeedKmh: 14, windDirDeg: 250, cloudCover: 0.45, precipitation: 0 },
    osmOk: false,
  });

  // Gradacja fotograficzna Dzień / Noc bezpośrednio na podkładzie Google Maps
  useEffect(() => {
    if (!map) return;
    const div = map.getDiv();
    if (!div) return;
    div.style.transition = 'filter 0.65s ease';
    div.style.filter =
      enabled && nightMode
        ? 'brightness(0.40) contrast(1.26) saturate(0.70) hue-rotate(192deg)'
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

    // OverlayView do dokładnej projekcji lat/lng -> piksele ekranu
    const overlay = new google.maps.OverlayView();
    overlay.onAdd = () => {};
    overlay.draw = () => {};
    overlay.onRemove = () => {};
    overlay.setMap(map);

    // Inicjalizacja WebGL1 (w pełni zgodny z iPadOS Safari)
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

    let cssW = 1;
    let cssH = 1;
    let maskDirty = true;
    let anchorLatLng = new google.maps.LatLng(50.967, 16.615);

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

    // Pobieranie wektorów OSM + pogody Open-Meteo dla widocznego kadru
    let fetchAbort: AbortController | null = null;
    let lastFetchKey = '';
    let fetchTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleVectorFetch = () => {
      if (fetchTimer) clearTimeout(fetchTimer);
      fetchTimer = setTimeout(async () => {
        const bounds = map.getBounds();
        const zoom = map.getZoom() ?? 12;
        if (!bounds) return;

        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        const key = `${sw.lat().toFixed(2)},${sw.lng().toFixed(2)},${ne.lat().toFixed(2)},${ne.lng().toFixed(2)},${Math.round(zoom)}`;
        if (key === lastFetchKey) return;
        lastFetchKey = key;

        const center = bounds.getCenter();
        anchorLatLng = new google.maps.LatLng(
          Math.round(center.lat() * 10) / 10,
          Math.round(center.lng() * 10) / 10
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
          if (!res.ok) return;
          const data = (await res.json()) as TerrainVectors;
          vectorsRef.current = data;
          maskDirty = true;

          const wKmh = Math.round(data.weather.windSpeedKmh);
          const waterN = data.waterPolygons.length;
          const forestN = data.forestPolygons.length;
          const roadN = data.roads.length;
          setStatus(
            data.osmOk
              ? `Wiatr ${wKmh} km/h · ${waterN} wód · ${forestN} lasów · ${roadN} dróg`
              : `Wiatr ${wKmh} km/h · Chmury 3D (przybliż po fale i ruch)`
          );
        } catch {
          // Przerwane kolejnym ruchem mapy
        }
      }, 420);
    };

    const listeners = [
      map.addListener('bounds_changed', () => {
        maskDirty = true;
      }),
      map.addListener('idle', () => {
        maskDirty = true;
        scheduleVectorFetch();
      }),
    ];
    scheduleVectorFetch();

    // Rasteryzacja wektorów OSM do tekstury maski (R=woda, G=brzeg, B=las)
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

      // Tryb 'lighter' pozwala niezależnie sumować kanały R, G i B!
      maskCtx.globalCompositeOperation = 'lighter';

      const { waterPolygons, shoreLines, forestPolygons } = vectorsRef.current;

      // Kanał R: woda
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

      // Kanał G: strefa linii brzegowej (miękki gradient w głąb wody/plaży)
      if (shoreLines.length > 0) {
        maskCtx.lineJoin = 'round';
        maskCtx.lineCap = 'round';
        const layers = [
          { w: 12, a: 0.25 },
          { w: 7, a: 0.40 },
          { w: 3, a: 0.55 },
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

      // Kanał B: lasy i zadrzewienia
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

    // Pętla 60 FPS: WebGL Shader + mikro-ruch na drogach (szczególnie w nocy)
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

      // 1. Render WebGL Shader (woda, piana przy brzegu, lasy, cienie chmur)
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

      // 2. Render strumienia świateł na realnych drogach OSM (Dzień: subtelne punkty, Noc: wstęgi świateł)
      if (fxCtx && proj) {
        const dpr = fxCanvas.width / cssW;
        fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
        fxCtx.save();
        fxCtx.scale(dpr, dpr);

        const roads = vectorsRef.current.roads;
        if (roads.length > 0 && zoom >= 12) {
          for (let rIdx = 0; rIdx < roads.length; rIdx++) {
            const road = roads[rIdx];
            if (!isNight && road.kind !== 'major') continue;

            // Projekcja punktów drogi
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
            if (screenPts.length < 2 || totalLen < 18) continue;

            // W nocy delikatna bursztynowa poświata głównych arterii
            if (isNight && road.kind === 'major') {
              fxCtx.strokeStyle = 'rgba(251, 191, 36, 0.14)';
              fxCtx.lineWidth = 3.2;
              fxCtx.beginPath();
              fxCtx.moveTo(screenPts[0].x, screenPts[0].y);
              for (let i = 1; i < screenPts.length; i++) {
                fxCtx.lineTo(screenPts[i].x, screenPts[i].y);
              }
              fxCtx.stroke();
            }

            // Pojazdy / punkty świateł płynące po geometrii drogi
            const count = Math.min(isNight ? 5 : 2, Math.max(1, Math.floor(totalLen / (isNight ? 75 : 150))));
            const speedPx = (road.kind === 'major' ? 38 : 20) * Math.max(0.5, (zoom - 10) * 0.35);

            for (let c = 0; c < count; c++) {
              const dir = c % 2 === 0 ? 1 : -1;
              const phase = ((now * speedPx + rIdx * 43 + c * (totalLen / count)) % totalLen + totalLen) % totalLen;
              const targetDist = dir === 1 ? phase : totalLen - phase;

              let acc = 0;
              for (let i = 1; i < screenPts.length; i++) {
                const a = screenPts[i - 1];
                const b = screenPts[i];
                const seg = Math.hypot(b.x - a.x, b.y - a.y);
                if (acc + seg >= targetDist && seg > 0.01) {
                  const t = (targetDist - acc) / seg;
                  const vx = a.x + (b.x - a.x) * t;
                  const vy = a.y + (b.y - a.y) * t;
                  const ux = ((b.x - a.x) / seg) * dir;
                  const uy = ((b.y - a.y) / seg) * dir;

                  if (isNight) {
                    // Ciepły reflektor z przodu + rubinowe światło tylne
                    fxCtx.fillStyle = 'rgba(255, 248, 220, 0.92)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx + ux * 1.6, vy + uy * 1.6, 1.8, 0, Math.PI * 2);
                    fxCtx.fill();

                    fxCtx.fillStyle = 'rgba(244, 63, 94, 0.85)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx - ux * 2.1, vy - uy * 2.1, 1.5, 0, Math.PI * 2);
                    fxCtx.fill();
                  } else {
                    // W dzień dyskretny, realistyczny błysk odległego auta
                    fxCtx.fillStyle = 'rgba(255, 255, 255, 0.72)';
                    fxCtx.beginPath();
                    fxCtx.arc(vx, vy, 1.35, 0, Math.PI * 2);
                    fxCtx.fill();
                  }
                  break;
                }
                acc += seg;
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

      {/* Kompaktowy panel sterowania Żywym Terenem (Dzień / Noc) */}
      <div
        style={{
          position: 'fixed',
          top: 16,
          left: 16,
          zIndex: 45,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
          padding: '7px 12px',
          borderRadius: 999,
          background: nightMode ? 'rgba(8, 15, 32, 0.88)' : 'rgba(6, 46, 36, 0.86)',
          border: '1px solid rgba(110, 231, 183, 0.45)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 11.5,
          fontFamily: 'system-ui, sans-serif',
          boxShadow: '0 8px 20px rgba(0,0,0,0.28)',
          maxWidth: '92vw',
        }}
      >
        <button
          type="button"
          onClick={() => setEnabled((v) => !v)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '4px 10px',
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
            padding: '4px 10px',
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
