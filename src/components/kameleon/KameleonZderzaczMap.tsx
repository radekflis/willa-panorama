'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const PARTICLE_COUNT = 65536;

const COMPUTE_WGSL = `
struct Uniforms {
  resolution: vec2<f32>,
  lensPos: vec2<f32>,
  time: f32,
  pressure: f32,
  collapse: f32,
  pad: f32,
};
struct Particle {
  pos: vec2<f32>,
  vel: vec2<f32>,
  energy: f32,
  seed: f32,
  pad0: f32,
  pad1: f32,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= ${PARTICLE_COUNT}u) { return; }
  var p = particles[i];
  let aspect = u.resolution.x / max(1.0, u.resolution.y);

  let angle = sin(p.pos.y * 3.1 + u.time * 0.45 + p.seed) * 1.4
            + cos(p.pos.x * 2.7 - u.time * 0.35) * 1.4;
  var acc = vec2<f32>(cos(angle), sin(angle)) * 0.00018;

  var toLens = u.lensPos - p.pos;
  toLens.x *= aspect;
  let dist = max(0.035, length(toLens));
  let dir = normalize(toLens);

  if (u.collapse > 0.05) {
    acc += dir * (0.0028 * u.collapse / (dist + 0.14));
  } else {
    let pull = (u.pressure - 0.35) * 0.00075 / (dist + 0.18);
    let swirl = vec2<f32>(-dir.y, dir.x) * (0.00065 * (0.4 + u.pressure) / (dist + 0.12));
    acc += dir * pull + swirl;
  }

  p.vel = (p.vel + acc) * 0.962;
  p.pos += vec2<f32>(p.vel.x / aspect, p.vel.y);

  if (p.pos.x < -1.08) { p.pos.x = 1.08; }
  if (p.pos.x > 1.08)  { p.pos.x = -1.08; }
  if (p.pos.y < -1.08) { p.pos.y = 1.08; }
  if (p.pos.y > 1.08)  { p.pos.y = -1.08; }

  let targetEnergy = clamp(1.0 - dist * 1.4 + length(p.vel) * 26.0 + u.collapse * 0.5, 0.0, 1.0);
  p.energy = mix(p.energy, targetEnergy, 0.12);
  particles[i] = p;
}
`;

const RENDER_WGSL = `
struct Uniforms {
  resolution: vec2<f32>,
  lensPos: vec2<f32>,
  time: f32,
  pressure: f32,
  collapse: f32,
  pad: f32,
};
struct Particle {
  pos: vec2<f32>,
  vel: vec2<f32>,
  energy: f32,
  seed: f32,
  pad0: f32,
  pad1: f32,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) energy: f32,
};

@vertex
fn vs(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> VSOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0,  1.0), vec2<f32>(1.0, -1.0), vec2<f32>( 1.0, 1.0)
  );
  let p = particles[iIdx];
  let corner = quad[vIdx];
  let sizePx = 2.2 + p.energy * 3.8;
  let offset = vec2<f32>(
    corner.x * sizePx / max(1.0, u.resolution.x),
    corner.y * sizePx / max(1.0, u.resolution.y)
  );
  var out: VSOut;
  out.pos = vec4<f32>(p.pos + offset, 0.0, 1.0);
  out.uv = corner;
  out.energy = p.energy;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 1.0) { discard; }
  let glow = exp(-r2 * 4.0);
  let emerald = vec3<f32>(0.06, 0.78, 0.52);
  let cyan    = vec3<f32>(0.02, 0.75, 0.88);
  let ruby    = vec3<f32>(0.96, 0.24, 0.40);
  let c1 = mix(emerald, cyan, clamp(in.energy * 1.6, 0.0, 1.0));
  let col = mix(c1, ruby, clamp((in.energy - 0.45) * 2.0, 0.0, 1.0));
  let alpha = glow * (0.16 + in.energy * 0.34);
  return vec4<f32>(col * alpha, alpha);
}
`;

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

interface ZderzaczResponse {
  query: string;
  isGeoIntent: boolean;
  matchNote: string | null;
  kameleonMode: string;
  target: { lon: number; lat: number; zoom: number; label: string; inPoland: boolean } | null;
  deposits: DepositHit[];
  rubyKeywords: string[];
  error?: string;
}

export default function KameleonZderzaczMap() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [smokeOn, setSmokeOn] = useState(true);
  const [midasVisible, setMidasVisible] = useState(false);
  const [result, setResult] = useState<ZderzaczResponse | null>(null);
  const [selected, setSelected] = useState<DepositHit | null>(null);
  const [infoNote, setInfoNote] = useState<string | null>(null);

  const collapseRef = useRef(0);
  const smokeOnRef = useRef(true);
  useEffect(() => { smokeOnRef.current = smokeOn; }, [smokeOn]);

  const [lensPos, setLensPos] = useState({ x: 320, y: 240 });
  const lensPhysics = useRef({
    x: 320, y: 240, vx: 0, vy: 0, dragging: false, lastX: 0, lastY: 0, lastTime: 0
  });

  useEffect(() => {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    lensPhysics.current.x = cx;
    lensPhysics.current.y = cy;
    setLensPos({ x: cx, y: cy });
  }, []);

  // Fizyka bezwładności lupy + wygaszanie impulsu Kolapsu
  useEffect(() => {
    let raf = 0;
    const step = () => {
      const p = lensPhysics.current;
      if (!p.dragging && (Math.abs(p.vx) > 0.15 || Math.abs(p.vy) > 0.15)) {
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.93;
        p.vy *= 0.93;
        const r = 84;
        if (p.x < r) { p.x = r; p.vx *= -0.55; }
        if (p.x > window.innerWidth - r) { p.x = window.innerWidth - r; p.vx *= -0.55; }
        if (p.y < r) { p.y = r; p.vy *= -0.55; }
        if (p.y > window.innerHeight - r) { p.y = window.innerHeight - r; p.vy *= -0.55; }
        setLensPos({ x: p.x, y: p.y });
      }
      collapseRef.current = collapseRef.current > 0.005 ? collapseRef.current * 0.94 : 0;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Przezroczysta warstwa WebGPU Compute Shaders (Kierunek 3) nad mapą
  useEffect(() => {
    const canvas = gpuCanvasRef.current;
    if (!canvas) return;
    let destroyed = false;
    let raf = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    async function initWebGPU() {
      const gpu = (navigator as any).gpu;
      if (!gpu || !canvas) return;
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return;
      const device = await adapter.requestDevice();
      const context = canvas.getContext('webgpu') as any;
      if (!context) return;

      const format = gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'premultiplied' });

      const initData = new Float32Array(PARTICLE_COUNT * 8);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const o = i * 8;
        initData[o + 0] = (Math.random() - 0.5) * 2.0;
        initData[o + 1] = (Math.random() - 0.5) * 2.0;
        initData[o + 2] = (Math.random() - 0.5) * 0.003;
        initData[o + 3] = (Math.random() - 0.5) * 0.003;
        initData[o + 4] = Math.random() * 0.25;
        initData[o + 5] = Math.random() * 6.2831;
      }

      const particleBuffer = device.createBuffer({
        size: initData.byteLength,
        usage: (window as any).GPUBufferUsage.STORAGE | (window as any).GPUBufferUsage.COPY_DST,
        mappedAtCreation: true
      });
      new Float32Array(particleBuffer.getMappedRange()).set(initData);
      particleBuffer.unmap();

      const uniformBuffer = device.createBuffer({
        size: 32,
        usage: (window as any).GPUBufferUsage.UNIFORM | (window as any).GPUBufferUsage.COPY_DST
      });

      const computePipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: COMPUTE_WGSL }), entryPoint: 'main' }
      });

      const renderPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: device.createShaderModule({ code: RENDER_WGSL }), entryPoint: 'vs' },
        fragment: {
          module: device.createShaderModule({ code: RENDER_WGSL }),
          entryPoint: 'fs',
          targets: [{
            format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
            }
          }]
        },
        primitive: { topology: 'triangle-list' }
      });

      const computeBG = device.createBindGroup({
        layout: computePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } }
        ]
      });

      const renderBG = device.createBindGroup({
        layout: renderPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } }
        ]
      });

      const startTime = performance.now();
      const frame = () => {
        if (destroyed || !canvas) return;
        const encoder = device.createCommandEncoder();

        if (smokeOnRef.current) {
          const t = (performance.now() - startTime) * 0.001;
          const p = lensPhysics.current;
          const ndcX = (p.x / Math.max(1, window.innerWidth)) * 2 - 1;
          const ndcY = 1 - (p.y / Math.max(1, window.innerHeight)) * 2;

          device.queue.writeBuffer(
            uniformBuffer,
            0,
            new Float32Array([canvas.width, canvas.height, ndcX, ndcY, t, 0.65, collapseRef.current, 0])
          );

          const cPass = encoder.beginComputePass();
          cPass.setPipeline(computePipeline);
          cPass.setBindGroup(0, computeBG);
          cPass.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / 64));
          cPass.end();
        }

        const rPass = encoder.beginRenderPass({
          colorAttachments: [{
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 }, // 100% przezroczyste tło nad mapą!
            loadOp: 'clear',
            storeOp: 'store'
          }]
        });

        if (smokeOnRef.current) {
          rPass.setPipeline(renderPipeline);
          rPass.setBindGroup(0, renderBG);
          rPass.draw(6, PARTICLE_COUNT);
        }
        rPass.end();
        device.queue.submit([encoder.finish()]);
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    }

    initWebGPU();
    return () => {
      destroyed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  // Mapa Kameleon (Geoportal HD + PIG-PIB MIDAS + Folia złóż)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      center: [16.62, 50.96],
      zoom: 13,
      pitch: 42,
      bearing: -10,
      maxZoom: 20,
      style: {
        version: 8,
        sources: {
          esriGlobal: {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 17
          },
          geoportalHD: {
            type: 'raster',
            tiles: [
              'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=Raster&STYLES=&FORMAT=image/jpeg&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}'
            ],
            tileSize: 256,
            bounds: [14.0, 49.0, 24.2, 55.0],
            maxzoom: 20
          },
          midasWms: {
            type: 'raster',
            tiles: [
              'https://cbdgmapa.pgi.gov.pl/arcgis/services/midas/MapServer/WMSServer?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=0,1,2,3&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}'
            ],
            tileSize: 256,
            bounds: [14.0, 49.0, 24.2, 55.0],
            maxzoom: 19
          }
        },
        layers: [
          { id: 'esri-layer', type: 'raster', source: 'esriGlobal' },
          { id: 'geoportal-hd-layer', type: 'raster', source: 'geoportalHD' },
          {
            id: 'midas-wms-layer',
            type: 'raster',
            source: 'midasWms',
            layout: { visibility: 'none' },
            paint: { 'raster-opacity': 0.65 }
          }
        ]
      }
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    map.on('style.load', () => {
      // Folia złóż (poligony z PIG-PIB MIDAS)
      map.addSource('zderzacz-foil', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'zderzacz-foil-fill',
        type: 'fill',
        source: 'zderzacz-foil',
        paint: {
          'fill-color': '#10b981',
          'fill-opacity': 0.38
        }
      });

      map.addLayer({
        id: 'zderzacz-foil-line',
        type: 'line',
        source: 'zderzacz-foil',
        paint: {
          'line-color': '#6ee7b7',
          'line-width': 3
        }
      });

      map.addSource('zderzacz-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'zderzacz-glow',
        type: 'circle',
        source: 'zderzacz-points',
        paint: { 'circle-radius': 18, 'circle-color': '#e11d48', 'circle-opacity': 0.4, 'circle-blur': 0.55 }
      });

      map.addLayer({
        id: 'zderzacz-core',
        type: 'circle',
        source: 'zderzacz-points',
        paint: { 'circle-radius': 7, 'circle-color': '#fecdd3', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#9f1239' }
      });

      map.on('click', 'zderzacz-core', (e: maplibregl.MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== 'Point') return;
        const p = f.properties as Record<string, unknown>;
        let attrs: Record<string, string> = {};
        if (typeof p.attributes === 'string') {
          try { attrs = JSON.parse(p.attributes); } catch {}
        }
        setSelected({
          id: String(p.id || ''),
          name: String(p.name || 'Złoże'),
          mineral: String(p.mineral || ''),
          status: String(p.status || ''),
          source: String(p.source || 'PIG-PIB MIDAS'),
          lon: (f.geometry.coordinates as [number, number])[0],
          lat: (f.geometry.coordinates as [number, number])[1],
          polygon: null,
          attributes: attrs
        });
      });
    });

    map.on('click', (e: maplibregl.MapMouseEvent) => {
      const hit = map.queryRenderedFeatures(e.point, { layers: ['zderzacz-core'] });
      if (hit.length > 0) return;
      lensPhysics.current.x = e.point.x;
      lensPhysics.current.y = e.point.y;
      lensPhysics.current.vx = 0;
      lensPhysics.current.vy = 0;
      setLensPos({ x: e.point.x, y: e.point.y });
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const toggleMidas = (force?: boolean) => {
    const map = mapRef.current;
    if (!map) return;
    const next = typeof force === 'boolean' ? force : !midasVisible;
    setMidasVisible(next);
    if (map.getLayer('midas-wms-layer')) {
      map.setLayoutProperty('midas-wms-layer', 'visibility', next ? 'visible' : 'none');
    }
  };

  const runZderzacz = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const map = mapRef.current;
    if (!map || !query.trim()) return;

    setBusy(true);
    setSelected(null);
    setInfoNote(null);
    collapseRef.current = 1.0; // Impuls Kolapsu na warstwie WebGPU!

    try {
      const res = await fetch('/api/sprytolupa/zderzacz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      const data = (await res.json()) as ZderzaczResponse;
      if (!res.ok || data.error) throw new Error(data.error || 'Błąd Zderzacza');

      setResult(data);
      if (data.matchNote) setInfoNote(data.matchNote);

      if (data.target) {
        map.flyTo({
          center: [data.target.lon, data.target.lat],
          zoom: data.target.zoom,
          pitch: 42,
          duration: 1500,
          essential: true
        });
      }

      toggleMidas(Boolean(data.target?.inPoland && data.isGeoIntent));

      // 1. Kolorowa folia na realnych poligonach złóż (lub strefie wokół punktu)
      const foilFeatures: GeoJSON.Feature[] = data.deposits.map((d) => {
        const ring = d.polygon && d.polygon.length >= 3
          ? d.polygon
          : [
              [d.lon - 0.012, d.lat - 0.008],
              [d.lon + 0.012, d.lat - 0.008],
              [d.lon + 0.012, d.lat + 0.008],
              [d.lon - 0.012, d.lat + 0.008],
              [d.lon - 0.012, d.lat - 0.008]
            ];
        return {
          type: 'Feature',
          properties: { name: d.name },
          geometry: { type: 'Polygon', coordinates: [ring] }
        };
      });

      const foilSrc = map.getSource('zderzacz-foil') as maplibregl.GeoJSONSource | undefined;
      foilSrc?.setData({ type: 'FeatureCollection', features: foilFeatures });

      // 2. Punkty klikalne
      const ptsSrc = map.getSource('zderzacz-points') as maplibregl.GeoJSONSource | undefined;
      ptsSrc?.setData({
        type: 'FeatureCollection',
        features: data.deposits.map((d) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [d.lon, d.lat] },
          properties: {
            id: d.id,
            name: d.name,
            mineral: d.mineral,
            status: d.status,
            source: d.source,
            attributes: JSON.stringify(d.attributes)
          }
        }))
      });
    } catch (err) {
      setInfoNote(err instanceof Error ? err.message : 'Błąd połączenia');
    } finally {
      setBusy(false);
    }
  };

  const focusDeposit = (kw: string) => {
    const map = mapRef.current;
    if (!map || !result) return;
    const hit = result.deposits.find((d) => d.name.toLowerCase().includes(kw.toLowerCase()));
    if (!hit) return;
    collapseRef.current = 0.85;
    map.flyTo({ center: [hit.lon, hit.lat], zoom: 14, pitch: 45, duration: 1100 });
    setSelected(hit);
  };

  const onLensDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = lensPhysics.current;
    p.dragging = true;
    p.vx = 0; p.vy = 0;
    p.lastX = e.clientX; p.lastY = e.clientY;
    p.lastTime = performance.now();
  };

  const onLensMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = lensPhysics.current;
    if (!p.dragging) return;
    e.stopPropagation();
    const now = performance.now();
    const dt = Math.max(8, now - p.lastTime);
    const dx = e.clientX - p.lastX;
    const dy = e.clientY - p.lastY;
    p.x += dx; p.y += dy;
    p.vx = (dx / dt) * 18;
    p.vy = (dy / dt) * 18;
    p.lastX = e.clientX; p.lastY = e.clientY;
    p.lastTime = now;
    setLensPos({ x: p.x, y: p.y });
  };

  const onLensUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = lensPhysics.current;
    if (!p.dragging) return;
    p.dragging = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
  };

  const attrList = selected ? Object.entries(selected.attributes).slice(0, 8) : [];

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#020617' }}>
      {/* Warstwa 1: Mapa HD (Geoportal + MIDAS + Folia złóż) */}
      <div ref={containerRef} style={{ position: 'absolute', inset: 0, zIndex: 1 }} />

      {/* Warstwa 2: Przezroczysty Dym Kwantowy WebGPU (65 536 cząstek) */}
      <canvas
        ref={gpuCanvasRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 12, pointerEvents: 'none' }}
      />

      {/* Panel sterowania */}
      <div
        style={{
          position: 'fixed',
          top: 16,
          left: 16,
          zIndex: 25,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
          padding: '8px 14px',
          borderRadius: 999,
          background: 'rgba(6, 46, 36, 0.88)',
          border: '1px solid rgba(110, 231, 183, 0.5)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 12,
          fontFamily: 'system-ui, sans-serif'
        }}
      >
        <strong>Kameleon + WebGPU</strong>
        <button
          type="button"
          onClick={() => setSmokeOn((v) => !v)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '4px 10px',
            background: smokeOn ? '#10b981' : 'rgba(255,255,255,0.16)',
            color: smokeOn ? '#022c22' : '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer'
          }}
        >
          Dym WebGPU: {smokeOn ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          onClick={() => toggleMidas()}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '4px 10px',
            background: midasVisible ? '#e11d48' : 'rgba(255,255,255,0.16)',
            color: '#fff',
            fontWeight: 700,
            fontSize: 11,
            cursor: 'pointer'
          }}
        >
          MIDAS: {midasVisible ? 'ON' : 'OFF'}
        </button>
      </div>

      {/* Warstwa 3: Ciemnozielona lupa butelkowa v4.5 */}
      <div
        onPointerDown={onLensDown}
        onPointerMove={onLensMove}
        onPointerUp={onLensUp}
        onPointerCancel={onLensUp}
        style={{
          position: 'fixed',
          left: lensPos.x,
          top: lensPos.y,
          transform: 'translate(-50%, -50%)',
          width: 168,
          height: 168,
          borderRadius: '50%',
          zIndex: 20,
          touchAction: 'none',
          cursor: 'grab',
          boxShadow: '0 12px 24px rgba(0, 0, 0, 0.45), 0 0 16px 3px rgba(16, 185, 129, 0.35)'
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            overflow: 'hidden',
            backdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
            WebkitBackdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
            boxShadow: 'inset 0 -10px 18px rgba(1, 12, 2, 0.92), inset 0 6px 12px rgba(1, 14, 2, 0.65)'
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              background: 'radial-gradient(circle at center, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.04) 55%, transparent 80%)'
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              backdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
              WebkitBackdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
              background: 'linear-gradient(180deg, rgba(1, 18, 3, 0.88) 0%, rgba(16, 84, 22, 0.42) 14%, rgba(190, 245, 195, 0.22) 21%, rgba(22, 98, 26, 0.34) 30%, rgba(12, 74, 18, 0.46) 62%, rgba(4, 34, 7, 0.82) 86%, rgba(1, 16, 3, 0.95) 100%), linear-gradient(90deg, rgba(1, 18, 3, 0.72) 0%, transparent 12%, transparent 88%, rgba(1, 18, 3, 0.78) 100%)'
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: '18% 14%',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: 3,
              fontFamily: 'system-ui, sans-serif',
              pointerEvents: 'none'
            }}
          >
            <form
              onSubmit={runZderzacz}
              onPointerDown={(e) => e.stopPropagation()}
              style={{ position: 'relative', width: '100%', pointerEvents: 'auto' }}
            >
              {!query && !focused && (
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3,
                    pointerEvents: 'none',
                    color: 'rgba(255,255,255,0.82)',
                    fontSize: 11,
                    textShadow: '0 1px 3px #000',
                    whiteSpace: 'nowrap'
                  }}
                >
                  <span className="animate-pulse" style={{ color: '#fff', fontWeight: 700 }}>|</span> Zapytaj...
                </div>
              )}
              <input
                aria-label="Zapytaj Zderzacz"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                style={{
                  boxSizing: 'border-box',
                  width: '100%',
                  height: 20,
                  padding: 0,
                  border: 0,
                  outline: 0,
                  background: 'transparent',
                  color: '#fff',
                  textShadow: '0 1px 3px #000',
                  fontSize: 16,
                  pointerEvents: 'auto'
                }}
              />
            </form>

            {result && result.rubyKeywords.length > 0 && !busy && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2, pointerEvents: 'auto' }}>
                {result.rubyKeywords.slice(0, 6).map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    title={kw}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => focusDeposit(kw)}
                    style={{
                      minWidth: 0,
                      height: 14,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      border: '1px solid rgba(255, 110, 125, 0.45)',
                      borderRadius: 3,
                      padding: '0 3px',
                      background: 'rgba(155, 17, 30, 0.8)',
                      color: '#fff',
                      fontSize: 9,
                      lineHeight: '12px',
                      cursor: 'pointer'
                    }}
                  >
                    {kw}
                  </button>
                ))}
              </div>
            )}

            {busy && (
              <div style={{ color: '#a7f3d0', fontSize: 9, textShadow: '0 1px 3px #000' }}>
                Kolaps + MIDAS...
              </div>
            )}

            {result && !busy && (
              <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: 8.5, textShadow: '0 1px 2px #000' }}>
                {result.deposits.length} złóż pasujących
              </div>
            )}
          </div>
        </div>
      </div>

      {infoNote && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            padding: '8px 14px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.92)',
            border: '1px solid rgba(251, 113, 133, 0.55)',
            color: '#fff',
            fontSize: 12,
            maxWidth: '90vw',
            textAlign: 'center',
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          {infoNote}
        </div>
      )}

      {selected && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 16,
            zIndex: 30,
            width: 'min(90vw, 370px)',
            maxHeight: '42vh',
            overflowY: 'auto',
            padding: 12,
            borderRadius: 14,
            background: 'rgba(15, 23, 42, 0.94)',
            border: '1px solid rgba(251, 113, 133, 0.65)',
            color: '#fff',
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ color: '#fecdd3', fontSize: 13 }}>{selected.name}</strong>
            <button
              type="button"
              onClick={() => setSelected(null)}
              style={{ border: 0, background: 'transparent', color: '#fff', cursor: 'pointer', fontSize: 14 }}
            >
              ✕
            </button>
          </div>
          <div style={{ fontSize: 11, color: '#6ee7b7', marginTop: 2 }}>{selected.source}</div>
          <div style={{ marginTop: 8, fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {attrList.map(([k, v]) => (
              <div key={k}>
                <span style={{ color: '#94a3b8' }}>{k}: </span>
                <span>{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
