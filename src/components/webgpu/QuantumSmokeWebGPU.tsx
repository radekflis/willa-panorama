'use client';

import React, { useEffect, useRef, useState } from 'react';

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

  // Pole wirowe (Dym Kwantowy)
  let angle = sin(p.pos.y * 3.1 + u.time * 0.45 + p.seed) * 1.4
            + cos(p.pos.x * 2.7 - u.time * 0.35) * 1.4;
  var acc = vec2<f32>(cos(angle), sin(angle)) * 0.00022;

  // Wektor do ciemnozielonej lupy (Tłok Informacyjny)
  var toLens = u.lensPos - p.pos;
  toLens.x *= aspect;
  let dist = max(0.035, length(toLens));
  let dir = normalize(toLens);

  if (u.collapse > 0.05) {
    // Gwałtowny Kolaps do środka lupy
    acc += dir * (0.0028 * u.collapse / (dist + 0.15));
  } else {
    // Ciśnienie / Tłok: przyciąganie na dystansie + wir wokół szkła
    let pull = (u.pressure - 0.35) * 0.0009 / (dist + 0.18);
    let swirl = vec2<f32>(-dir.y, dir.x) * (0.00075 * (0.4 + u.pressure) / (dist + 0.12));
    acc += dir * pull + swirl;
  }

  p.vel = (p.vel + acc) * 0.965;
  p.pos += vec2<f32>(p.vel.x / aspect, p.vel.y);

  // Zawijanie krawędzi przestrzeni
  if (p.pos.x < -1.08) { p.pos.x = 1.08; }
  if (p.pos.x > 1.08)  { p.pos.x = -1.08; }
  if (p.pos.y < -1.08) { p.pos.y = 1.08; }
  if (p.pos.y > 1.08)  { p.pos.y = -1.08; }

  // Energia cząstki rośnie przy wysokim ciśnieniu blisko lupy
  let targetEnergy = clamp(1.0 - dist * 1.35 + length(p.vel) * 28.0 + u.collapse * 0.5, 0.0, 1.0);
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
  let sizePx = 2.6 + p.energy * 4.2;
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
  let glow = exp(-r2 * 3.8);

  let emerald = vec3<f32>(0.06, 0.72, 0.50);
  let cyan    = vec3<f32>(0.02, 0.71, 0.83);
  let ruby    = vec3<f32>(0.95, 0.25, 0.38);

  let c1 = mix(emerald, cyan, clamp(in.energy * 1.6, 0.0, 1.0));
  let col = mix(c1, ruby, clamp((in.energy - 0.45) * 2.0, 0.0, 1.0));

  return vec4<f32>(col, glow * (0.28 + in.energy * 0.45));
}
`;

export default function QuantumSmokeWebGPU() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [engineMode, setEngineMode] = useState<'loading' | 'webgpu' | 'fallback'>('loading');
  const [pressure, setPressure] = useState(65);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  const pressureRef = useRef(0.65);
  const collapseRef = useRef(0);

  const [lensPos, setLensPos] = useState({ x: 320, y: 240 });
  const lensPhysics = useRef({
    x: 320,
    y: 240,
    vx: 0,
    vy: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    lastTime: 0
  });

  useEffect(() => {
    pressureRef.current = pressure / 100;
  }, [pressure]);

  useEffect(() => {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    lensPhysics.current.x = cx;
    lensPhysics.current.y = cy;
    setLensPos({ x: cx, y: cy });
  }, []);

  // Fizyka bezwładności ciemnozielonej lupy (flick)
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
      if (collapseRef.current > 0.005) {
        collapseRef.current *= 0.94;
      } else {
        collapseRef.current = 0;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Inicjalizacja WebGPU Compute Shaders (z fallbackiem 2D gdyby brakło WebGPU)
  useEffect(() => {
    const canvas = canvasRef.current;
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

    async function initWebGPU(): Promise<boolean> {
      const gpu = (navigator as any).gpu;
      if (!gpu || !canvas) return false;
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return false;
      const device = await adapter.requestDevice();
      const context = canvas.getContext('webgpu') as any;
      if (!context) return false;

      const format = gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'premultiplied' });

      // Inicjalizacja 65 536 cząstek Dymu Kwantowego
      const initData = new Float32Array(PARTICLE_COUNT * 8);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const o = i * 8;
        initData[o + 0] = (Math.random() - 0.5) * 2.0;
        initData[o + 1] = (Math.random() - 0.5) * 2.0;
        initData[o + 2] = (Math.random() - 0.5) * 0.004;
        initData[o + 3] = (Math.random() - 0.5) * 0.004;
        initData[o + 4] = Math.random() * 0.3;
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
        compute: {
          module: device.createShaderModule({ code: COMPUTE_WGSL }),
          entryPoint: 'main'
        }
      });

      const renderPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module: device.createShaderModule({ code: RENDER_WGSL }),
          entryPoint: 'vs'
        },
        fragment: {
          module: device.createShaderModule({ code: RENDER_WGSL }),
          entryPoint: 'fs',
          targets: [{
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
            }
          }]
        },
        primitive: { topology: 'triangle-list' }
      });

      const computeBindGroup = device.createBindGroup({
        layout: computePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } }
        ]
      });

      const renderBindGroup = device.createBindGroup({
        layout: renderPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } }
        ]
      });

      setEngineMode('webgpu');
      const startTime = performance.now();

      const frame = () => {
        if (destroyed || !canvas) return;
        const t = (performance.now() - startTime) * 0.001;
        const p = lensPhysics.current;
        const ndcX = (p.x / Math.max(1, window.innerWidth)) * 2 - 1;
        const ndcY = 1 - (p.y / Math.max(1, window.innerHeight)) * 2;

        device.queue.writeBuffer(
          uniformBuffer,
          0,
          new Float32Array([
            canvas.width,
            canvas.height,
            ndcX,
            ndcY,
            t,
            pressureRef.current,
            collapseRef.current,
            0
          ])
        );

        const encoder = device.createCommandEncoder();

        const cPass = encoder.beginComputePass();
        cPass.setPipeline(computePipeline);
        cPass.setBindGroup(0, computeBindGroup);
        cPass.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / 64));
        cPass.end();

        const rPass = encoder.beginRenderPass({
          colorAttachments: [{
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0.015, g: 0.03, b: 0.06, a: 1 },
            loadOp: 'clear',
            storeOp: 'store'
          }]
        });
        rPass.setPipeline(renderPipeline);
        rPass.setBindGroup(0, renderBindGroup);
        rPass.draw(6, PARTICLE_COUNT);
        rPass.end();

        device.queue.submit([encoder.finish()]);
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
      return true;
    }

    initWebGPU().then((ok) => {
      if (ok || destroyed || !canvas) return;
      setEngineMode('fallback');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const pts = Array.from({ length: 1800 }, () => ({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        vx: (Math.random() - 0.5) * 1.5,
        vy: (Math.random() - 0.5) * 1.5
      }));
      const draw2d = () => {
        if (destroyed || !canvas) return;
        const dpr = canvas.width / Math.max(1, window.innerWidth);
        const lx = lensPhysics.current.x * dpr;
        const ly = lensPhysics.current.y * dpr;
        ctx.fillStyle = 'rgba(4, 8, 16, 0.24)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (const pt of pts) {
          const dx = lx - pt.x;
          const dy = ly - pt.y;
          const d = Math.max(25, Math.hypot(dx, dy));
          const force = (collapseRef.current > 0.05 ? 4.5 : pressureRef.current * 0.6) / d;
          pt.vx = (pt.vx + dx * force * 0.08 - dy * 0.012 / d) * 0.96;
          pt.vy = (pt.vy + dy * force * 0.08 + dx * 0.012 / d) * 0.96;
          pt.x = (pt.x + pt.vx + canvas.width) % canvas.width;
          pt.y = (pt.y + pt.vy + canvas.height) % canvas.height;
          ctx.fillStyle = d < 180 * dpr ? '#fb7185' : '#10b981';
          ctx.fillRect(pt.x, pt.y, 2.2, 2.2);
        }
        raf = requestAnimationFrame(draw2d);
      };
      raf = requestAnimationFrame(draw2d);
    });

    return () => {
      destroyed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  const triggerCollapse = (e?: React.FormEvent) => {
    e?.preventDefault();
    collapseRef.current = 1.0;
  };

  const onLensDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = lensPhysics.current;
    p.dragging = true;
    p.vx = 0;
    p.vy = 0;
    p.lastX = e.clientX;
    p.lastY = e.clientY;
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
    p.x += dx;
    p.y += dy;
    p.vx = (dx / dt) * 18;
    p.vy = (dy / dt) * 18;
    p.lastX = e.clientX;
    p.lastY = e.clientY;
    p.lastTime = now;
    setLensPos({ x: p.x, y: p.y });
  };

  const onLensUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = lensPhysics.current;
    if (!p.dragging) return;
    p.dragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  return (
    <div
      onClick={(e) => {
        lensPhysics.current.x = e.clientX;
        lensPhysics.current.y = e.clientY;
        lensPhysics.current.vx = 0;
        lensPhysics.current.vy = 0;
        setLensPos({ x: e.clientX, y: e.clientY });
      }}
      style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#040810' }}
    >
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />

      {/* Panel sterowania WebGPU Compute */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: 16,
          left: 16,
          zIndex: 25,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          padding: '8px 14px',
          borderRadius: 14,
          background: 'rgba(6, 46, 36, 0.86)',
          border: '1px solid rgba(110, 231, 183, 0.5)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 12,
          fontFamily: 'system-ui, sans-serif',
          maxWidth: '92vw'
        }}
      >
        <strong>
          {engineMode === 'webgpu'
            ? `WebGPU Compute · ${PARTICLE_COUNT.toLocaleString()} cząstek`
            : engineMode === 'fallback'
              ? 'Tryb awaryjny 2D (brak WebGPU)'
              : 'Startuję GPU...'}
        </strong>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>Tłok</span>
          <input
            type="range"
            min={0}
            max={100}
            value={pressure}
            onChange={(e) => setPressure(Number(e.target.value))}
            style={{ width: 90, accentColor: '#10b981' }}
          />
        </label>
        <button
          type="button"
          onClick={() => triggerCollapse()}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '5px 12px',
            background: '#e11d48',
            color: '#fff',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          Kolaps!
        </button>
      </div>

      {/* Ciemnozielona lupa butelkowa v4.5 */}
      <div
        onClick={(e) => e.stopPropagation()}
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
          boxShadow: '0 12px 24px rgba(0, 0, 0, 0.45), 0 0 18px 4px rgba(16, 185, 129, 0.35)'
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
              onSubmit={triggerCollapse}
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
                  <span className="animate-pulse" style={{ color: '#fff', fontWeight: 700 }}>|</span> Impuls...
                </div>
              )}
              <input
                aria-label="Impuls kwantowy"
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
            <div style={{ fontSize: 8.5, color: '#a7f3d0', textShadow: '0 1px 2px #000' }}>
              Popchnij lupę · Enter = Kolaps
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
