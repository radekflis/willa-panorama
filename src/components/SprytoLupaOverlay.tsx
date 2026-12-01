'use client';

import React, { useEffect, useRef, useState } from 'react';

export type IntentCategory = 'all' | 'dzialki' | 'energia' | 'natura';

export interface LupaPoint {
  id: string;
  label: string;
  category: Exclude<IntentCategory, 'all'>;
  /** Pozycja punktu na ekranie w pikselach (z projekcji mapy) */
  x: number;
  y: number;
  actionType: 'layer' | 'link' | 'native';
  payload?: string;
}

interface SprytoLupaOverlayProps {
  points: LupaPoint[];
  onPointActivate?: (point: LupaPoint) => void;
  /** Opcjonalnie: przekazanie kliknięcia w pusty teren mapy */
  onMapTap?: (x: number, y: number) => void;
}

export default function SprytoLupaOverlay({
  points,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [intent, setIntent] = useState<IntentCategory>('all');
  const [edgeMode, setEdgeMode] = useState(true); // "Nad palcem" na krawędzi
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [sigmaDisplay, setSigmaDisplay] = useState<string>('0.00');
  const [activePointName, setActivePointName] = useState<string | null>(null);

  // Refy dla pętli fizyki 60fps
  const intentRef = useRef(intent);
  const edgeModeRef = useRef(edgeMode);
  const simLightRef = useRef(simLight);
  const pointsRef = useRef(points);

  useEffect(() => { intentRef.current = intent; }, [intent]);
  useEffect(() => { edgeModeRef.current = edgeMode; }, [edgeMode]);
  useEffect(() => { simLightRef.current = simLight; }, [simLight]);
  useEffect(() => { pointsRef.current = points; }, [points]);

  // Stan żyroskopu
  const gyroRef = useRef({ beta: 0, gamma: 0, active: false, hasEvent: false });

  const enableGyro = async () => {
    try {
      const DME = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DME?.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') {
          setGyroState('blocked');
          return;
        }
      }
      gyroRef.current.active = true;
      gyroRef.current.hasEvent = false;
      setGyroState('on');

      // Diagnostyka iPadOS / iframe po 900ms
      setTimeout(() => {
        if (!gyroRef.current.hasEvent) {
          setGyroState('blocked');
        }
      }, 900);
    } catch {
      setGyroState('blocked');
    }
  };

  useEffect(() => {
    const onOrient = (e: DeviceOrientationEvent) => {
      if (!gyroRef.current.active) return;
      if (e.beta !== null && e.gamma !== null) {
        gyroRef.current.hasEvent = true;
        gyroRef.current.beta = e.beta;
        gyroRef.current.gamma = e.gamma;
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = window.innerWidth;
    let H = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    // Rozmiar kropli dopasowany do urządzenia (iPad vs smartfon)
    const getBaseRadius = () => (W < 640 ? 50 : 78);

    // Fizyka kropli
    const drop = {
      x: W * 0.5,
      y: H * 0.5,
      vx: 0,
      vy: 0,
      r: getBaseRadius(),
      targetX: null as number | null,
      targetY: null as number | null,
      dragging: false,
      pointerId: -1,
      touchX: 0,
      touchY: 0,
      lastX: 0,
      lastY: 0,
      downTime: 0,
      downX: 0,
      downY: 0,
      indentStrength: 0,
      indentAngle: Math.PI * 0.5,
      rippleT: 0,
      rippleX: 0,
      rippleY: 0,
      lockedPoint: null as LupaPoint | null,
    };

    const VERTS = 72;
    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;

    // Super Suma Asertywna (ΣA)
    const computeSigmaA = (p: LupaPoint, dist: number, r: number) => {
      const currentIntent = intentRef.current;
      const intentMatch =
        currentIntent === 'all' ? 0.78 : p.category === currentIntent ? 1.0 : 0.18;
      const proximity = Math.max(0, 1 - dist / (r * 2.4));
      const speed = Math.hypot(drop.vx, drop.vy);
      const calmFactor = Math.max(0.25, 1 - speed / 28);
      // Wzór asertywny: wzmacnia zgodność intencji i bliskości
      const raw = intentMatch * 0.58 + proximity * 0.32 + calmFactor * 0.1;
      return Math.min(1, Math.max(0, raw * intentMatch + proximity * 0.25));
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dist = Math.hypot(px - drop.x, py - drop.y);
      const hitRadius = drop.r + (edgeModeRef.current ? 42 : 16);

      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;

      if (dist <= hitRadius) {
        // Złapanie kropli lub kliknięcie w jej środek
        drop.dragging = true;
        drop.pointerId = e.pointerId;
        drop.targetX = null;
        drop.targetY = null;
        drop.touchX = px;
        drop.touchY = py;
        drop.lastX = px;
        drop.lastY = py;
        canvas.setPointerCapture(e.pointerId);
      } else {
        // Tap-to-Glide: wołanie kropli w dowolny punkt mapy
        drop.targetX = px;
        drop.targetY = py;
        onMapTap?.(px, py);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      const dx = px - drop.lastX;
      const dy = py - drop.lastY;

      // Cel środka kropli: na krawędzi ("Nad palcem") lub pod palcem
      const desiredX = px;
      const desiredY = edgeModeRef.current ? py - drop.r * 0.96 : py;

      drop.vx = (desiredX - drop.x) * 0.34 + dx * 0.45;
      drop.vy = (desiredY - drop.y) * 0.34 + dy * 0.45;
      drop.x += drop.vx;
      drop.y += drop.vy;

      drop.touchX = px;
      drop.touchY = py;
      drop.lastX = px;
      drop.lastY = py;
      drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
      drop.indentStrength = Math.min(1, drop.indentStrength + 0.25);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      const elapsed = performance.now() - drop.downTime;
      const moved = Math.hypot(drop.lastX - drop.downX, drop.lastY - drop.downY);

      // Krótkie kliknięcie w punkt wewnątrz kropli -> odpalenie scenariusza
      if (elapsed < 260 && moved < 10 && drop.lockedPoint) {
        drop.rippleT = 1.0;
        drop.rippleX = drop.downX;
        drop.rippleY = drop.downY;
        onPointActivate?.(drop.lockedPoint);
      } else {
        // Pchnięcie z bezwładnością
        drop.vx *= 1.15;
        drop.vy *= 1.15;
      }

      drop.dragging = false;
      drop.pointerId = -1;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    const loop = () => {
      t += 0.032;
      drop.r = getBaseRadius();

      // 1. Ruch swobodny / Tap-to-Glide / Żyroskop
      if (!drop.dragging) {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 4) {
            drop.targetX = null;
            drop.targetY = null;
            drop.vx *= 0.5;
            drop.vy *= 0.5;
          } else {
            drop.vx += dx * 0.022;
            drop.vy += dy * 0.022;
            drop.vx *= 0.86;
            drop.vy *= 0.86;
          }
        } else {
          // Żyroskopowy poślizg
          if (gyroRef.current.active && gyroRef.current.hasEvent) {
            drop.vx += (gyroRef.current.gamma || 0) * 0.015;
            drop.vy += ((gyroRef.current.beta || 0) - 35) * 0.015;
          }
          drop.vx *= 0.945;
          drop.vy *= 0.945;
        }

        // 2. Silnik Intencji & Super Sumy Asertywnej (ΣA)
        let bestPoint: LupaPoint | null = null;
        let bestSigma = 0;

        for (const p of pointsRef.current) {
          const d = Math.hypot(p.x - drop.x, p.y - drop.y);
          if (d < drop.r * 2.2) {
            const s = computeSigmaA(p, d, drop.r);
            if (s > bestSigma) {
              bestSigma = s;
              bestPoint = p;
            }
          }
        }

        if (bestPoint && bestSigma > 0.52) {
          const dx = bestPoint.x - drop.x;
          const dy = bestPoint.y - drop.y;
          const pull = (bestSigma - 0.5) * 0.14;
          drop.vx = drop.vx * (1 - pull * 1.8) + dx * pull * 0.35;
          drop.vy = drop.vy * (1 - pull * 1.8) + dy * pull * 0.35;
          drop.lockedPoint = Math.hypot(dx, dy) < drop.r * 0.85 ? bestPoint : null;
        } else {
          drop.lockedPoint = null;
        }

        drop.x += drop.vx;
        drop.y += drop.vy;

        // Odbicie od krawędzi ekranu
        const pad = drop.r + 12;
        if (drop.x < pad) { drop.x = pad; drop.vx *= -0.45; }
        if (drop.x > W - pad) { drop.x = W - pad; drop.vx *= -0.45; }
        if (drop.y < pad) { drop.y = pad; drop.vy *= -0.45; }
        if (drop.y > H - pad) { drop.y = H - pad; drop.vy *= -0.45; }

        // Odświeżanie HUD co 120ms
        const now = performance.now();
        if (now - lastHudUpdate > 120) {
          lastHudUpdate = now;
          setSigmaDisplay(bestSigma.toFixed(2));
          setActivePointName(drop.lockedPoint ? drop.lockedPoint.label : null);
        }
      }

      if (drop.rippleT > 0) drop.rippleT = Math.max(0, drop.rippleT - 0.035);

      // 3. Rysowanie 72-wierzchołkowej kropli 3D
      ctx.clearRect(0, 0, W, H);

      const speed = Math.hypot(drop.vx, drop.vy);
      const moveAngle = Math.atan2(drop.vy, drop.vx);
      const stretch = Math.min(0.16, speed * 0.0085);

      // Kąt wirtualnego światła (żyroskop lub symulacja)
      const lightAngle = simLightRef.current
        ? t * 0.7
        : gyroRef.current.hasEvent
          ? Math.atan2(gyroRef.current.beta - 35, gyroRef.current.gamma)
          : -Math.PI * 0.72;

      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < VERTS; i++) {
        const a = (i / VERTS) * Math.PI * 2;
        // Ciągły, żywy morphing kapilarny (nawet w spoczynku)
        const capillary =
          Math.sin(a * 2 + t * 1.4) * 1.35 +
          Math.cos(a * 3 - t * 1.9) * 0.95 +
          Math.sin(a * 4 + t * 2.3) * 0.55;

        // Rozciągnięcie wzdłuż ruchu (zachowanie objętości)
        const rel = a - moveAngle;
        const motionDeform = Math.cos(rel * 2) * stretch * drop.r;

        // Fizyczne wgniecenie krawędzi od palca (Gauss)
        let dAngle = a - drop.indentAngle;
        while (dAngle > Math.PI) dAngle -= Math.PI * 2;
        while (dAngle < -Math.PI) dAngle += Math.PI * 2;
        const indent =
          drop.indentStrength *
          drop.r *
          0.16 *
          Math.exp(-(dAngle * dAngle) / 0.18);
        const bulge = drop.indentStrength * drop.r * 0.03;

        const rad = drop.r + capillary + motionDeform - indent + bulge;
        pts.push({
          x: drop.x + Math.cos(a) * rad,
          y: drop.y + Math.sin(a) * rad,
        });
      }

      const traceDropPath = () => {
        ctx.beginPath();
        for (let i = 0; i < VERTS; i++) {
          const p0 = pts[i];
          const p1 = pts[(i + 1) % VERTS];
          const mx = (p0.x + p1.x) * 0.5;
          const my = (p0.y + p1.y) * 0.5;
          if (i === 0) ctx.moveTo(mx, my);
          else ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
        }
        ctx.closePath();
      };

      // Ciasny cień kontaktowy na mapie (kropla płynie PO mapie, nie leci)
      ctx.save();
      ctx.shadowColor = 'rgba(10, 22, 32, 0.32)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetX = -Math.cos(lightAngle) * 5;
      ctx.shadowOffsetY = -Math.sin(lightAngle) * 5 + 3;
      traceDropPath();
      ctx.fillStyle = 'rgba(215, 240, 255, 0.14)';
      ctx.fill();
      ctx.restore();

      // Wnętrze soczewki 3D + kaustyka
      ctx.save();
      traceDropPath();
      ctx.clip();

      const innerGrad = ctx.createRadialGradient(
        drop.x + Math.cos(lightAngle) * drop.r * 0.35,
        drop.y + Math.sin(lightAngle) * drop.r * 0.35,
        drop.r * 0.08,
        drop.x,
        drop.y,
        drop.r * 1.05
      );
      innerGrad.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
      innerGrad.addColorStop(0.55, 'rgba(220, 245, 255, 0.06)');
      innerGrad.addColorStop(0.88, 'rgba(14, 38, 56, 0.18)');
      innerGrad.addColorStop(1, 'rgba(255, 255, 255, 0.45)');
      ctx.fillStyle = innerGrad;
      ctx.fillRect(drop.x - drop.r - 20, drop.y - drop.r - 20, (drop.r + 20) * 2, (drop.r + 20) * 2);

      // Fala po kliknięciu punktu wewnątrz kropli
      if (drop.rippleT > 0) {
        ctx.beginPath();
        ctx.arc(drop.rippleX, drop.rippleY, (1 - drop.rippleT) * drop.r * 0.9, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${drop.rippleT * 0.85})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Wewnętrzny pierścień i mikro-etykieta, gdy kropla stoi nad punktem
      if (drop.lockedPoint) {
        ctx.beginPath();
        ctx.arc(drop.lockedPoint.x, drop.lockedPoint.y, 16 + Math.sin(t * 4) * 2, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.textAlign = 'center';
        ctx.fillText(drop.lockedPoint.label, drop.x, drop.y + drop.r * 0.68);
      }

      ctx.restore();

      // Krawędź jubilerska łapiąca wirtualne światło
      ctx.save();
      traceDropPath();
      const rimGrad = ctx.createLinearGradient(
        drop.x + Math.cos(lightAngle) * drop.r,
        drop.y + Math.sin(lightAngle) * drop.r,
        drop.x - Math.cos(lightAngle) * drop.r,
        drop.y - Math.sin(lightAngle) * drop.r
      );
      rimGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      rimGrad.addColorStop(0.45, 'rgba(186, 230, 253, 0.35)');
      rimGrad.addColorStop(1, 'rgba(255, 255, 255, 0.72)');
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();

      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
    };
  }, [onMapTap, onPointActivate]);

  return (
    <div className="pointer-events-none fixed inset-0 z-30 select-none">
      {/* Warstwa kropli 3D */}
      <canvas
        ref={canvasRef}
        className="pointer-events-auto h-full w-full touch-none"
      />

      {/* Górny pasek intencji + ΣA */}
      <div className="pointer-events-auto fixed left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-slate-200/70 bg-white/85 px-3 py-1.5 text-xs shadow-sm backdrop-blur-md">
        {(['all', 'dzialki', 'energia', 'natura'] as IntentCategory[]).map((cat) => (
          <button
            key={cat}
            onClick={() => setIntent(cat)}
            className={`rounded-full px-2.5 py-1 font-medium transition ${
              intent === cat
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            {cat === 'all' ? 'Wszystkie' : cat.charAt(0).toUpperCase() + cat.slice(1)}
          </button>
        ))}
        <span className="ml-1 font-mono text-[11px] text-emerald-700">
          ΣA {sigmaDisplay}
        </span>
        {activePointName && (
          <span className="hidden font-mono text-[11px] text-slate-600 sm:inline">
            · {activePointName}
          </span>
        )}
      </div>

      {/* Dolny pasek sterowania */}
      <div className="pointer-events-auto fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-slate-200/70 bg-white/85 px-3 py-1.5 text-xs shadow-sm backdrop-blur-md">
        <button
          onClick={() => setEdgeMode((v) => !v)}
          className={`rounded-full px-3 py-1 font-medium ${
            edgeMode ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
          }`}
        >
          Nad palcem: {edgeMode ? 'ON' : 'OFF'}
        </button>

        <button
          onClick={enableGyro}
          className="rounded-full bg-slate-100 px-3 py-1 font-medium text-slate-800 hover:bg-slate-200"
        >
          Żyroskop: {gyroState === 'on' ? 'ON' : gyroState === 'blocked' ? 'Zablok.' : 'OFF'}
        </button>

        <button
          onClick={() => setSimLight((v) => !v)}
          className={`rounded-full px-3 py-1 font-medium ${
            simLight ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-700'
          }`}
        >
          Światło
        </button>
      </div>
    </div>
  );
}
