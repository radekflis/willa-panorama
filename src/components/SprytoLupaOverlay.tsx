'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createSprytoLupaOptics, NUM_POINTS } from './sprytoLupaOptics';

export type IntentCategory = 'all' | 'dzialki' | 'energia' | 'natura';

export interface LupaPoint {
  id: string;
  label: string;
  category: Exclude<IntentCategory, 'all'>;
  x: number;
  y: number;
  actionType: 'layer' | 'link' | 'native';
  payload?: string;
}

interface SprytoLupaOverlayProps {
  points?: LupaPoint[];
  onPointActivate?: (point: LupaPoint) => void;
  onMapTap?: (x: number, y: number) => void;
}

const getDefaultPoints = (W: number, H: number): LupaPoint[] => [
  { id: 'p1', label: 'Działka 142/4 · 1.2 ha', category: 'dzialki', x: W * 0.28, y: H * 0.34, actionType: 'layer' },
  { id: 'p2', label: 'BESS 200 MW · GPZ', category: 'energia', x: W * 0.68, y: H * 0.38, actionType: 'layer' },
  { id: 'p3', label: 'Jezioro · Strefa NATURA', category: 'natura', x: W * 0.42, y: H * 0.66, actionType: 'native' },
  { id: 'p4', label: 'Działka 88/1 · Rolna', category: 'dzialki', x: W * 0.74, y: H * 0.68, actionType: 'link', payload: 'https://geoportal.gov.pl' },
  { id: 'p5', label: 'Linia 110 kV · Węzeł', category: 'energia', x: W * 0.24, y: H * 0.62, actionType: 'native' },
];

export default function SprytoLupaOverlay({
  points,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const opticsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dropRef = useRef<HTMLDivElement | null>(null);
  const [intent, setIntent] = useState<IntentCategory>('all');
  const [edgeMode, setEdgeMode] = useState(true);
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [sigmaDisplay, setSigmaDisplay] = useState('0.00');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [opticsError, setOpticsError] = useState<string | null>(null);

  const intentRef = useRef(intent);
  const edgeModeRef = useRef(edgeMode);
  const simLightRef = useRef(simLight);
  const pointsRef = useRef<LupaPoint[]>(points ?? []);

  useEffect(() => { intentRef.current = intent; }, [intent]);
  useEffect(() => { edgeModeRef.current = edgeMode; }, [edgeMode]);
  useEffect(() => { simLightRef.current = simLight; }, [simLight]);
  useEffect(() => {
    if (points && points.length > 0) pointsRef.current = points;
  }, [points]);

  const gyroRef = useRef({ beta: 35, gamma: 0, active: false, hasEvent: false });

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
      setTimeout(() => {
        if (!gyroRef.current.hasEvent) setGyroState('blocked');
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
    const opticsCanvas = opticsCanvasRef.current;
    if (!canvas || !opticsCanvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let optics: ReturnType<typeof createSprytoLupaOptics> | null = null;
    const initOptics = () => {
      try {
        optics = createSprytoLupaOptics(opticsCanvas);
        setOpticsError(null);
      } catch (error) {
        console.error('Nie można uruchomić optyki SprytoLupy:', error);
        setOpticsError('Optyka WebGL jest niedostępna.');
      }
    };
    const onContextLost = (event: Event) => {
      event.preventDefault();
      optics = null;
      console.error('Utracono kontekst WebGL SprytoLupy.');
      setOpticsError('Utracono kontekst optyki WebGL.');
    };
    const onContextRestored = () => {
      initOptics();
    };
    opticsCanvas.addEventListener('webglcontextlost', onContextLost);
    opticsCanvas.addEventListener('webglcontextrestored', onContextRestored);
    initOptics();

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
      if (!points || points.length === 0) {
        pointsRef.current = getDefaultPoints(W, H);
      }
    };
    resize();
    window.addEventListener('resize', resize);

    const getBaseRadius = () => (W < 640 ? 50 : 78);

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
      activeLayerPoint: null as LupaPoint | null,
      measureRingPoint: null as LupaPoint | null,
    };

    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;
    const nodes = Array.from({ length: NUM_POINTS }, () => ({ rOffset: 0, vOffset: 0 }));
    const nodeOffsets = new Float32Array(NUM_POINTS);
    let lastFrameTime = performance.now();
    let previousSpeed = 0;
    let previousMotionAngle = 0;
    let previousX = drop.x;
    let previousY = drop.y;

    const exciteNodes = (angle: number, strength: number) => {
      nodes.forEach((node, i) => {
        node.vOffset += Math.cos(2 * (i * Math.PI * 2 / NUM_POINTS - angle)) * strength;
      });
    };

    const impulseNodes = () => {
      nodes.forEach((node, i) => {
        node.vOffset += Math.sin(i * 0.6) * 8 / drop.r;
      });
    };

    const computeSigmaA = (p: LupaPoint, dist: number, r: number) => {
      const currentIntent = intentRef.current;
      const intentMatch =
        currentIntent === 'all' ? 0.78 : p.category === currentIntent ? 1.0 : 0.18;
      const proximity = Math.max(0, 1 - dist / (r * 2.4));
      const speed = Math.hypot(drop.vx, drop.vy);
      const calmFactor = Math.max(0.25, 1 - speed / 28);
      const raw = intentMatch * 0.58 + proximity * 0.32 + calmFactor * 0.1;
      return Math.min(1, Math.max(0, raw * intentMatch + proximity * 0.25));
    };

    const triggerPointAction = (pt: LupaPoint) => {
      if (onPointActivate) {
        onPointActivate(pt);
      }
      if (pt.actionType === 'layer') {
        drop.activeLayerPoint = drop.activeLayerPoint?.id === pt.id ? null : pt;
        setStatusMsg(`WARSTWA: ${pt.label}`);
      } else if (pt.actionType === 'native') {
        drop.measureRingPoint = drop.measureRingPoint?.id === pt.id ? null : pt;
        setStatusMsg(`POMIAR 100m/250m: ${pt.label}`);
      } else if (pt.actionType === 'link') {
        setStatusMsg(`LINK: ${pt.label}`);
        if (pt.payload) window.open(pt.payload, '_blank', 'noopener,noreferrer');
      }
      setTimeout(() => setStatusMsg(null), 2600);
    };

    let mapPointerId: number | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (mapPointerId !== null) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dist = Math.hypot(px - drop.x, py - drop.y);
      const hitRadius = drop.r + (edgeModeRef.current ? 44 : 18);
      if (drop.dragging && dist > hitRadius) return;

      impulseNodes();
      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;

      if (dist <= hitRadius) {
        exciteNodes(Math.atan2(py - drop.y, px - drop.x), 0.004);
        drop.dragging = true;
        drop.pointerId = e.pointerId;
        drop.targetX = null;
        drop.targetY = null;
        drop.lastX = px;
        drop.lastY = py;
        drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
        drop.indentStrength = 0.7;
        canvas.setPointerCapture(e.pointerId);
      } else {
        // Tap-to-Glide
        mapPointerId = e.pointerId;
        drop.targetX = px;
        drop.targetY = py;
        canvas.setPointerCapture(e.pointerId);
        onMapTap?.(px, py);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerId === mapPointerId) {
        const rect = canvas.getBoundingClientRect();
        drop.targetX = e.clientX - rect.left;
        drop.targetY = e.clientY - rect.top;
        return;
      }
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      const dx = px - drop.lastX;
      const dy = py - drop.lastY;

      const desiredX = px;
      const desiredY = edgeModeRef.current ? py - drop.r * 0.96 : py;

      drop.vx = (desiredX - drop.x) * 0.34 + dx * 0.45;
      drop.vy = (desiredY - drop.y) * 0.34 + dy * 0.45;
      drop.x += drop.vx;
      drop.y += drop.vy;

      drop.lastX = px;
      drop.lastY = py;
      drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
      drop.indentStrength = Math.min(1, drop.indentStrength + 0.22);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId === mapPointerId) {
        if (e.type === 'pointerup') {
          const rect = canvas.getBoundingClientRect();
          drop.targetX = e.clientX - rect.left;
          drop.targetY = e.clientY - rect.top;
        }
        mapPointerId = null;
        return;
      }
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      exciteNodes(Math.atan2(drop.vy, drop.vx), 0.003);
      const elapsed = performance.now() - drop.downTime;
      const moved = Math.hypot(drop.lastX - drop.downX, drop.lastY - drop.downY);

      if (elapsed < 260 && moved < 10 && drop.lockedPoint) {
        drop.rippleT = 1.0;
        drop.rippleX = drop.downX;
        drop.rippleY = drop.downY;
        triggerPointAction(drop.lockedPoint);
      } else {
        drop.vx *= 1.18;
        drop.vy *= 1.18;
      }

      drop.dragging = false;
      drop.pointerId = -1;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    const loop = (now: number) => {
      const frameTime = Math.min((now - lastFrameTime) / (1000 / 60), 2);
      lastFrameTime = now;
      t += 0.032;
      drop.r = getBaseRadius();
      let reachedTarget = false;

      if (!drop.dragging) {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 0.8 && Math.hypot(drop.vx, drop.vy) < 0.2) {
            reachedTarget = dist > 0 || drop.vx !== 0 || drop.vy !== 0;
            drop.x = drop.targetX;
            drop.y = drop.targetY;
            drop.vx = 0;
            drop.vy = 0;
          } else {
            drop.vx += dx * 0.022;
            drop.vy += dy * 0.022;
            drop.vx *= 0.86;
            drop.vy *= 0.86;
          }
        } else {
          if (gyroRef.current.active && gyroRef.current.hasEvent) {
            drop.vx += (gyroRef.current.gamma || 0) * 0.015;
            drop.vy += ((gyroRef.current.beta || 35) - 35) * 0.015;
          }
          drop.vx *= 0.945;
          drop.vy *= 0.945;
        }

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
          if (drop.targetX === null) {
            drop.vx = drop.vx * (1 - pull * 1.8) + dx * pull * 0.35;
            drop.vy = drop.vy * (1 - pull * 1.8) + dy * pull * 0.35;
          }
          drop.lockedPoint = Math.hypot(dx, dy) < drop.r * 0.85 ? bestPoint : null;
        } else {
          drop.lockedPoint = null;
        }

        drop.x += drop.vx;
        drop.y += drop.vy;

        if (drop.targetX === null) {
          const pad = drop.r + 12;
          if (drop.x < pad) { drop.x = pad; drop.vx *= -0.45; }
          if (drop.x > W - pad) { drop.x = W - pad; drop.vx *= -0.45; }
          if (drop.y < pad) { drop.y = pad; drop.vy *= -0.45; }
          if (drop.y > H - pad) { drop.y = H - pad; drop.vy *= -0.45; }
        }

        const now = performance.now();
        if (now - lastHudUpdate > 120) {
          lastHudUpdate = now;
          setSigmaDisplay(bestSigma.toFixed(2));
        }
      }

      if (drop.rippleT > 0) drop.rippleT = Math.max(0, drop.rippleT - 0.035);

      ctx.clearRect(0, 0, W, H);

      // Aktywna warstwa / pierścień pomiarowy na mapie
      if (drop.activeLayerPoint) {
        const p = drop.activeLayerPoint;
        ctx.save();
        ctx.beginPath();
        ctx.rect(p.x - 42, p.y - 28, 84, 56);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      if (drop.measureRingPoint) {
        const p = drop.measureRingPoint;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 55, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 110, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Punkty orientacyjne (delikatne kropki)
      for (const p of pointsRef.current) {
        const matched = intentRef.current === 'all' || p.category === intentRef.current;
        ctx.beginPath();
        ctx.arc(p.x, p.y, matched ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = matched ? 'rgba(16, 185, 129, 0.9)' : 'rgba(100, 116, 139, 0.45)';
        ctx.fill();
      }

      const velocity = Math.hypot(drop.vx, drop.vy);
      const angle = Math.atan2(drop.vy, drop.vx);
      const stretch = velocity < 0.2 ? 0 : Math.min(velocity * 0.012, 0.35);
      const scaleX = 1 + stretch;
      const scaleY = 1 - stretch * 0.45;
      const size = drop.r * 2;

      const lightAngle = simLightRef.current
        ? t * 0.7
        : gyroRef.current.hasEvent
          ? Math.atan2(gyroRef.current.beta - 35, gyroRef.current.gamma)
          : -Math.PI * 0.75;

      const visualVx = drop.dragging ? (drop.x - previousX) / Math.max(frameTime, 0.01) : drop.vx;
      const visualVy = drop.dragging ? (drop.y - previousY) / Math.max(frameTime, 0.01) : drop.vy;
      const speed = Math.hypot(visualVx, visualVy);
      const motionAngle = Math.atan2(visualVy, visualVx);
      if (reachedTarget || (speed < 0.05 && previousSpeed >= 0.05)) {
        impulseNodes();
        exciteNodes(previousMotionAngle, Math.min(previousSpeed * 0.0005, 0.006));
      }
      if (speed >= 0.05) previousMotionAngle = motionAngle;
      previousSpeed = speed;
      previousX = drop.x;
      previousY = drop.y;

      const steps = Math.max(1, Math.ceil(frameTime));
      const dt = frameTime / steps;
      for (let step = 0; step < steps; step++) {
        const offsets = nodes.map((node) => node.rOffset);
        nodes.forEach((node, i) => {
          const theta = i * Math.PI * 2 / NUM_POINTS - motionAngle;
          const align = Math.cos(2 * theta);
          const dragDeform = Math.max(-22, Math.min(22, align * speed * 2.4));
          const target = speed < 0.05 ? 0 : dragDeform / drop.r;
          const tension = offsets[(i + 1) % NUM_POINTS] + offsets[(i + NUM_POINTS - 1) % NUM_POINTS] - 2 * offsets[i];
          node.vOffset += (tension * 0.32 + (target - node.rOffset) * 0.045) * dt;
          node.vOffset *= Math.pow(0.93, dt);
          node.rOffset = Math.max(-22 / drop.r, Math.min(22 / drop.r, node.rOffset + node.vOffset * dt));
        });
      }
      nodes.forEach((node, i) => {
        const surfaceWave = speed < 0.05 ? Math.sin(now / 1000 * 1.4 + i * 0.4) * 1.2 : 0;
        nodeOffsets[i] = node.rOffset + surfaceWave / drop.r;
      });
      optics?.render(drop.x, drop.y, drop.r, lightAngle, nodeOffsets, W, H);

      if (dropRef.current) {
        dropRef.current.style.width = `${size}px`;
        dropRef.current.style.height = `${size}px`;
        dropRef.current.style.transform = `translate3d(${drop.x - size / 2}px, ${drop.y - size / 2}px, 0)`;
        dropRef.current.style.visibility = 'visible';
      }

      const traceDropPath = () => {
        ctx.beginPath();
        ctx.ellipse(drop.x, drop.y, drop.r * scaleX, drop.r * scaleY, angle, 0, Math.PI * 2);
      };

      ctx.save();
      traceDropPath();
      ctx.clip();

      if (drop.rippleT > 0) {
        ctx.beginPath();
        ctx.arc(drop.rippleX, drop.rippleY, (1 - drop.rippleT) * drop.r * 0.9, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${drop.rippleT * 0.9})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      if (drop.lockedPoint) {
        ctx.beginPath();
        ctx.arc(drop.lockedPoint.x, drop.lockedPoint.y, 16 + Math.sin(t * 4) * 2, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.95)';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.textAlign = 'center';
        ctx.fillText(drop.lockedPoint.label, drop.x, drop.y + drop.r * 0.68);
      }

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
      opticsCanvas.removeEventListener('webglcontextlost', onContextLost);
      opticsCanvas.removeEventListener('webglcontextrestored', onContextRestored);
      optics?.dispose();
    };
  }, [onMapTap, onPointActivate, points]);

  const pillStyle: React.CSSProperties = {
    pointerEvents: 'auto',
    position: 'fixed',
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 12px',
    borderRadius: 9999,
    background: 'rgba(255,255,255,0.88)',
    backdropFilter: 'blur(10px)',
    border: '1px solid rgba(226,232,240,0.9)',
    boxShadow: '0 4px 14px rgba(15,23,42,0.08)',
    fontSize: 12,
    fontFamily: 'system-ui, sans-serif',
    zIndex: 50,
  };

  const btnStyle = (active: boolean): React.CSSProperties => ({
    border: 'none',
    borderRadius: 9999,
    padding: '4px 10px',
    cursor: 'pointer',
    fontWeight: 600,
    fontSize: 12,
    background: active ? '#0f172a' : 'rgba(241,245,249,0.9)',
    color: active ? '#ffffff' : '#334155',
  });

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 40, pointerEvents: 'none', userSelect: 'none' }}>
      <div
        ref={dropRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          zIndex: 0,
          visibility: 'hidden',
          pointerEvents: 'none',
          border: 'none',
          borderRadius: '50%',
        }}
      />
      <canvas
        ref={opticsCanvasRef}
        style={{ position: 'absolute', inset: 0, zIndex: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      />
      <canvas
        ref={canvasRef}
        style={{ position: 'relative', zIndex: 1, width: '100%', height: '100%', pointerEvents: 'auto', touchAction: 'none' }}
      />

      {/* Górny pasek intencji + ΣA */}
      <div style={{ ...pillStyle, top: 12 }}>
        {(['all', 'dzialki', 'energia', 'natura'] as IntentCategory[]).map((cat) => (
          <button key={cat} onClick={() => setIntent(cat)} style={btnStyle(intent === cat)}>
            {cat === 'all' ? 'Wszystkie' : cat.charAt(0).toUpperCase() + cat.slice(1)}
          </button>
        ))}
        <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, color: '#047857', marginLeft: 4 }}>
          ΣA {sigmaDisplay}
        </span>
      </div>

      {/* Komunikat po kliknięciu punktu wewnątrz kropli */}
      {(opticsError || statusMsg) && (
        <div style={{ ...pillStyle, top: 56, background: '#0f172a', color: '#fff', border: 'none' }}>
          {opticsError || statusMsg}
        </div>
      )}

      {/* Dolny pasek sterowania */}
      <div style={{ ...pillStyle, bottom: 16 }}>
        <button onClick={() => setEdgeMode((v) => !v)} style={btnStyle(edgeMode)}>
          Nad palcem: {edgeMode ? 'ON' : 'OFF'}
        </button>
        <button onClick={enableGyro} style={btnStyle(gyroState === 'on')}>
          Żyroskop: {gyroState === 'on' ? 'ON' : gyroState === 'blocked' ? 'Zablok.' : 'OFF'}
        </button>
        <button onClick={() => setSimLight((v) => !v)} style={btnStyle(simLight)}>
          Światło
        </button>
      </div>
    </div>
  );
}
