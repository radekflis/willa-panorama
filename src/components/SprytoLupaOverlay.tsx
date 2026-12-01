'use client';

import React, { useEffect, useRef, useState } from 'react';

export type IntentCategory = 'dzialki' | 'energia' | 'natura' | 'all';

export interface LupaPoint {
  id: string;
  label: string;
  sublabel?: string;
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

const CATEGORY_COLORS: Record<Exclude<IntentCategory, 'all'>, string> = {
  dzialki: '#f59e0b',
  energia: '#0ea5e9',
  natura: '#10b981',
};

const ACTION_BADGE: Record<LupaPoint['actionType'], string> = {
  layer: '◈ WARSTWA',
  link: '↗ LINK',
  native: '◎ POMIAR',
};

const getDefaultPoints = (W: number, H: number): LupaPoint[] => [
  { id: 'p1', label: 'Działka 118/2', sublabel: 'Linia brzegowa', category: 'dzialki', x: W * 0.62, y: H * 0.56, actionType: 'link', payload: 'https://geoportal.gov.pl' },
  { id: 'p2', label: 'Działka 412/8', sublabel: 'Grunt rolny', category: 'dzialki', x: W * 0.27, y: H * 0.61, actionType: 'layer' },
  { id: 'p3', label: 'Strefa 143/1', sublabel: 'Teren inwestycyjny', category: 'dzialki', x: W * 0.76, y: H * 0.46, actionType: 'layer' },
  { id: 'p4', label: 'Magazyn BESS', sublabel: '200 MW · GPZ', category: 'energia', x: W * 0.50, y: H * 0.67, actionType: 'layer' },
  { id: 'p5', label: 'GPZ 110 kV', sublabel: 'Węzeł sieciowy', category: 'energia', x: W * 0.69, y: H * 0.37, actionType: 'native' },
  { id: 'p6', label: 'Korytarz WN', sublabel: 'Pas techniczny', category: 'energia', x: W * 0.23, y: H * 0.38, actionType: 'native' },
  { id: 'p7', label: 'Jezioro Mietkowskie', sublabel: 'Strefa NATURA', category: 'natura', x: W * 0.47, y: H * 0.48, actionType: 'native' },
  { id: 'p8', label: 'Punkt Widokowy', sublabel: 'Panorama Ślęży', category: 'natura', x: W * 0.74, y: H * 0.66, actionType: 'layer' },
];

export default function SprytoLupaOverlay({
  points,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [intent, setIntent] = useState<IntentCategory>('dzialki');
  const [sizeMode, setSizeMode] = useState<'ipad' | 'phone'>('ipad');
  const [zoom, setZoom] = useState<1.8 | 2.4 | 3.2>(1.8);
  const [edgeMode, setEdgeMode] = useState(true);
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [sigmaDisplay, setSigmaDisplay] = useState('0.00');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const intentRef = useRef(intent);
  const sizeModeRef = useRef(sizeMode);
  const zoomRef = useRef(zoom);
  const edgeModeRef = useRef(edgeMode);
  const simLightRef = useRef(simLight);
  const pointsRef = useRef<LupaPoint[]>(points ?? []);

  useEffect(() => { intentRef.current = intent; }, [intent]);
  useEffect(() => { sizeModeRef.current = sizeMode; }, [sizeMode]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { edgeModeRef.current = edgeMode; }, [edgeMode]);
  useEffect(() => { simLightRef.current = simLight; }, [simLight]);
  useEffect(() => {
    if (points && points.length > 0) pointsRef.current = points;
  }, [points]);

  const gyroRef = useRef({ beta: 35, gamma: 0, active: false, hasEvent: false });

  const enableGyro = async () => {
    if (gyroState === 'on') {
      gyroRef.current.active = false;
      setGyroState('off');
      return;
    }
    try {
      const DME = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DME?.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') {
          setGyroState('blocked');
          setToastMsg('iPadOS zablokował żyroskop — sprawdź ustawienia Safari');
          setTimeout(() => setToastMsg(null), 2600);
          return;
        }
      }
      gyroRef.current.active = true;
      gyroRef.current.hasEvent = false;
      setGyroState('on');
      setTimeout(() => {
        if (!gyroRef.current.hasEvent) {
          setGyroState('blocked');
          setToastMsg('Brak odczytu z czujnika ruchu — włącz Symulację światła');
          setTimeout(() => setToastMsg(null), 2600);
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
      if (!points || points.length === 0) {
        pointsRef.current = getDefaultPoints(W, H);
      }
    };
    resize();
    window.addEventListener('resize', resize);

    const getTargetRadius = () => (sizeModeRef.current === 'ipad' ? 78 : 49.5);

    const drop = {
      x: W * 0.62,
      y: H * 0.56,
      vx: 0,
      vy: 0,
      r: getTargetRadius(),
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

    const VERTS = 72;
    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;

    const computeSigmaA = (p: LupaPoint, dist: number, r: number) => {
      const currentIntent = intentRef.current;
      const intentMatch =
        currentIntent === 'all' ? 0.82 : p.category === currentIntent ? 1.0 : 0.16;
      const proximity = Math.max(0, 1 - dist / (r * 2.5));
      const speed = Math.hypot(drop.vx, drop.vy);
      const calmFactor = Math.max(0.25, 1 - speed / 26);
      const raw = intentMatch * 0.6 + proximity * 0.3 + calmFactor * 0.1;
      return Math.min(1, Math.max(0, raw * intentMatch + proximity * 0.32));
    };

    const triggerPointAction = (pt: LupaPoint) => {
      onPointActivate?.(pt);
      if (pt.actionType === 'layer') {
        drop.activeLayerPoint = drop.activeLayerPoint?.id === pt.id ? null : pt;
        setToastMsg(`◈ WARSTWA: ${pt.label}`);
      } else if (pt.actionType === 'native') {
        drop.measureRingPoint = drop.measureRingPoint?.id === pt.id ? null : pt;
        setToastMsg(`◎ POMIAR 100m / 250m: ${pt.label}`);
      } else if (pt.actionType === 'link') {
        setToastMsg(`↗ LINK: ${pt.label}`);
        if (pt.payload) window.open(pt.payload, '_blank', 'noopener,noreferrer');
      }
      setTimeout(() => setToastMsg(null), 2600);
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dist = Math.hypot(px - drop.x, py - drop.y);
      const hitRadius = drop.r + (edgeModeRef.current ? 46 : 18);

      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;

      if (dist <= hitRadius) {
        drop.dragging = true;
        drop.pointerId = e.pointerId;
        drop.targetX = null;
        drop.targetY = null;
        drop.lastX = px;
        drop.lastY = py;
        drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
        drop.indentStrength = 0.72;
        canvas.setPointerCapture(e.pointerId);
      } else {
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
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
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

    const drawRoundedRect = (
      x: number,
      y: number,
      w: number,
      h: number,
      r: number
    ) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    const loop = () => {
      t += 0.032;
      const targetR = getTargetRadius();
      drop.r += (targetR - drop.r) * 0.14;

      if (!drop.dragging) {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 4) {
            drop.targetX = null;
            drop.targetY = null;
            drop.vx *= 0.45;
            drop.vy *= 0.45;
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
          if (d < drop.r * 2.3) {
            const s = computeSigmaA(p, d, drop.r);
            if (s > bestSigma) {
              bestSigma = s;
              bestPoint = p;
            }
          }
        }

        if (bestPoint && bestSigma > 0.5) {
          const dx = bestPoint.x - drop.x;
          const dy = bestPoint.y - drop.y;
          const pull = (bestSigma - 0.48) * 0.16;
          drop.vx = drop.vx * (1 - pull * 1.7) + dx * pull * 0.38;
          drop.vy = drop.vy * (1 - pull * 1.7) + dy * pull * 0.38;
          drop.lockedPoint = Math.hypot(dx, dy) < drop.r * 0.9 ? bestPoint : null;
        } else {
          drop.lockedPoint = null;
        }

        drop.x += drop.vx;
        drop.y += drop.vy;

        const pad = drop.r + 14;
        if (drop.x < pad) { drop.x = pad; drop.vx *= -0.45; }
        if (drop.x > W - pad) { drop.x = W - pad; drop.vx *= -0.45; }
        if (drop.y < pad + 56) { drop.y = pad + 56; drop.vy *= -0.45; }
        if (drop.y > H - pad - 68) { drop.y = H - pad - 68; drop.vy *= -0.45; }

        const now = performance.now();
        if (now - lastHudUpdate > 100) {
          lastHudUpdate = now;
          setSigmaDisplay(bestSigma.toFixed(2));
        }
      }

      if (drop.rippleT > 0) drop.rippleT = Math.max(0, drop.rippleT - 0.035);

      ctx.clearRect(0, 0, W, H);

      // Aktywna warstwa
      if (drop.activeLayerPoint) {
        const p = drop.activeLayerPoint;
        const col = CATEGORY_COLORS[p.category];
        ctx.save();
        ctx.beginPath();
        ctx.rect(p.x - 46, p.y - 30, 92, 60);
        ctx.fillStyle = `${col}2e`;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Pierścień pomiarowy
      if (drop.measureRingPoint) {
        const p = drop.measureRingPoint;
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = '#0ea5e9';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 58, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 116, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Punkty orientacyjne na mapie
      for (const p of pointsRef.current) {
        const matched = intentRef.current === 'all' || p.category === intentRef.current;
        const col = CATEGORY_COLORS[p.category];
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, matched ? 7 : 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.strokeStyle = matched ? col : 'rgba(148,163,184,0.6)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.x, p.y, matched ? 3.2 : 2.2, 0, Math.PI * 2);
        ctx.fillStyle = matched ? col : 'rgba(148,163,184,0.7)';
        ctx.fill();
        ctx.restore();
      }

      // 72-wierzchołkowa kropla 3D
      const speed = Math.hypot(drop.vx, drop.vy);
      const moveAngle = Math.atan2(drop.vy, drop.vx);
      const stretch = Math.min(0.16, speed * 0.0085);

      const lightAngle = simLightRef.current
        ? t * 0.75
        : gyroRef.current.hasEvent
          ? Math.atan2(gyroRef.current.beta - 35, gyroRef.current.gamma)
          : -Math.PI * 0.72;

      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < VERTS; i++) {
        const a = (i / VERTS) * Math.PI * 2;
        const capillary =
          Math.sin(a * 2 + t * 1.45) * 1.45 +
          Math.cos(a * 3 - t * 1.9) * 1.0 +
          Math.sin(a * 4 + t * 2.35) * 0.55;

        const rel = a - moveAngle;
        const motionDeform = Math.cos(rel * 2) * stretch * drop.r;

        let dAngle = a - drop.indentAngle;
        while (dAngle > Math.PI) dAngle -= Math.PI * 2;
        while (dAngle < -Math.PI) dAngle += Math.PI * 2;
        const indent =
          drop.indentStrength * drop.r * 0.17 * Math.exp(-(dAngle * dAngle) / 0.18);
        const bulge = drop.indentStrength * drop.r * 0.032;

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

      // 1. Cień kontaktowy z kaustyką (kropla leży na powierzchni mapy)
      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetX = -Math.cos(lightAngle) * 5;
      ctx.shadowOffsetY = -Math.sin(lightAngle) * 5 + 4;
      traceDropPath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fill();
      ctx.restore();

      // 2. Wnętrze soczewki 3D
      ctx.save();
      traceDropPath();
      ctx.clip();

      // Subtelna jasna kopuła + ciemniejszy menisk przy krawędzi (efekt szkła 3D)
      const zoomTint = zoomRef.current > 2 ? 0.24 : 0.18;
      const domeGrad = ctx.createRadialGradient(
        drop.x + Math.cos(lightAngle) * drop.r * 0.38,
        drop.y + Math.sin(lightAngle) * drop.r * 0.38,
        drop.r * 0.06,
        drop.x,
        drop.y,
        drop.r * 1.04
      );
      domeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
      domeGrad.addColorStop(0.48, 'rgba(248, 252, 255, 0.08)');
      domeGrad.addColorStop(0.84, `rgba(15, 23, 42, ${zoomTint})`);
      domeGrad.addColorStop(1, 'rgba(255, 255, 255, 0.62)');
      ctx.fillStyle = domeGrad;
      ctx.fillRect(drop.x - drop.r - 24, drop.y - drop.r - 24, (drop.r + 24) * 2, (drop.r + 24) * 2);

      // Jasny półksiężyc odbicia światła na kopule (jak na makiecie v4.5)
      ctx.save();
      ctx.translate(drop.x, drop.y);
      ctx.rotate(lightAngle + Math.PI * 0.72);
      ctx.beginPath();
      ctx.ellipse(-drop.r * 0.34, -drop.r * 0.36, drop.r * 0.26, drop.r * 0.11, -0.55, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.fill();
      ctx.restore();

      // Fala po kliknięciu w środek kropli
      if (drop.rippleT > 0) {
        ctx.beginPath();
        ctx.arc(drop.rippleX, drop.rippleY, (1 - drop.rippleT) * drop.r * 0.92, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${drop.rippleT * 0.92})`;
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      // Pierścień aktywnego punktu + ciemna kapsułka w dolnym łuku kropli (1:1 z makietą)
      if (drop.lockedPoint) {
        const lp = drop.lockedPoint;
        const col = CATEGORY_COLORS[lp.category];

        // Pulsujący pierścień na punkcie
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, 13 + Math.sin(t * 4) * 1.8, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(lp.x, lp.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();

        // Ciemna kapsułka w dolnej części kropli: "Działka 118/2 · ↗ LINK"
        const badgeText = `${lp.label}  ·  ${ACTION_BADGE[lp.actionType]}`;
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, monospace';
        const tw = ctx.measureText(badgeText).width;
        const bw = Math.min(drop.r * 1.72, tw + 20);
        const bh = 22;
        const bx = drop.x - bw * 0.5;
        const by = drop.y + drop.r * 0.42;

        drawRoundedRect(bx, by, bw, bh, 11);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, drop.x, by + bh * 0.5 + 0.5, bw - 12);
      }

      ctx.restore();

      // 3. Krawędź jubilerska łapiąca światło
      ctx.save();
      traceDropPath();
      const rimGrad = ctx.createLinearGradient(
        drop.x + Math.cos(lightAngle) * drop.r,
        drop.y + Math.sin(lightAngle) * drop.r,
        drop.x - Math.cos(lightAngle) * drop.r,
        drop.y - Math.sin(lightAngle) * drop.r
      );
      rimGrad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      rimGrad.addColorStop(0.45, 'rgba(203, 213, 225, 0.45)');
      rimGrad.addColorStop(1, 'rgba(255, 255, 255, 0.82)');
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 2.4;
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
  }, [onMapTap, onPointActivate, points]);

  const intentColor = (cat: IntentCategory) => {
    if (cat === 'dzialki') return '#f59e0b';
    if (cat === 'energia') return '#0ea5e9';
    if (cat === 'natura') return '#10b981';
    return '#0f172a';
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        pointerEvents: 'none',
        userSelect: 'none',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
      }}
    >
      {/* Warstwa 3D kropli */}
      <canvas
        ref={canvasRef}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100vw',
          height: '100vh',
          pointerEvents: 'auto',
          touchAction: 'none',
        }}
      />

      {/* GÓRNY PASEK INTENCJI + ΣA (1:1 z makietą v4.5) */}
      <div
        style={{
          pointerEvents: 'auto',
          position: 'fixed',
          top: 14,
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 10px',
          borderRadius: 9999,
          background: 'rgba(255, 255, 255, 0.94)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          border: '1px solid rgba(226, 232, 240, 0.95)',
          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.10)',
          zIndex: 10000,
          whiteSpace: 'nowrap',
        }}
      >
        {(
          [
            { id: 'dzialki', label: 'Działki' },
            { id: 'energia', label: 'Energia' },
            { id: 'natura', label: 'Natura' },
            { id: 'all', label: 'Wszystkie' },
          ] as { id: IntentCategory; label: string }[]
        ).map((item) => {
          const active = intent === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setIntent(item.id)}
              style={{
                border: 'none',
                borderRadius: 9999,
                padding: '6px 14px',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                background: active ? intentColor(item.id) : 'transparent',
                color: active ? '#ffffff' : '#334155',
                transition: 'all 0.15s ease',
              }}
            >
              {item.label}
            </button>
          );
        })}

        <div
          style={{
            marginLeft: 18,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 11px',
            borderRadius: 9999,
            background: '#f1f5f9',
            fontFamily: 'ui-monospace, SFMono-Regular, monospace',
            fontSize: 12,
            fontWeight: 700,
            color: '#334155',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#14b8a6',
              display: 'inline-block',
            }}
          />
          <span>ΣA {sigmaDisplay}</span>
        </div>
      </div>

      {/* Komunikat akcji */}
      {toastMsg && (
        <div
          style={{
            position: 'fixed',
            top: 66,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '7px 14px',
            borderRadius: 9999,
            background: '#0f172a',
            color: '#ffffff',
            fontSize: 12,
            fontWeight: 600,
            boxShadow: '0 8px 20px rgba(15,23,42,0.2)',
            zIndex: 10001,
          }}
        >
          {toastMsg}
        </div>
      )}

      {/* DOLNY PASEK STEROWANIA (1:1 z makietą v4.5) */}
      <div
        style={{
          pointerEvents: 'auto',
          position: 'fixed',
          bottom: 18,
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '7px 10px',
          borderRadius: 9999,
          background: 'rgba(255, 255, 255, 0.94)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          border: '1px solid rgba(226, 232, 240, 0.95)',
          boxShadow: '0 10px 28px rgba(15, 23, 42, 0.12)',
          zIndex: 10000,
          maxWidth: '96vw',
          overflowX: 'auto',
        }}
      >
        {/* iPad 156px / Smartfon 99px */}
        <div style={{ display: 'flex', gap: 4, background: '#f1f5f9', padding: 3, borderRadius: 9999 }}>
          <button
            onClick={() => setSizeMode('ipad')}
            style={{
              border: 'none',
              borderRadius: 9999,
              padding: '5px 12px',
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 1.15,
              cursor: 'pointer',
              background: sizeMode === 'ipad' ? '#0f172a' : 'transparent',
              color: sizeMode === 'ipad' ? '#ffffff' : '#475569',
            }}
          >
            iPad<br />156px
          </button>
          <button
            onClick={() => setSizeMode('phone')}
            style={{
              border: 'none',
              borderRadius: 9999,
              padding: '5px 12px',
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 1.15,
              cursor: 'pointer',
              background: sizeMode === 'phone' ? '#0f172a' : 'transparent',
              color: sizeMode === 'phone' ? '#ffffff' : '#475569',
            }}
          >
            Smartfon<br />99px
          </button>
        </div>

        {/* 1.8× / 2.4× / 3.2× */}
        <div style={{ display: 'flex', gap: 3, background: '#f1f5f9', padding: 3, borderRadius: 9999 }}>
          {([1.8, 2.4, 3.2] as const).map((z) => (
            <button
              key={z}
              onClick={() => setZoom(z)}
              style={{
                border: 'none',
                borderRadius: 9999,
                padding: '6px 10px',
                fontSize: 12,
                fontWeight: 600,
                fontFamily: 'ui-monospace, monospace',
                cursor: 'pointer',
                background: zoom === z ? '#0f172a' : 'transparent',
                color: zoom === z ? '#ffffff' : '#475569',
              }}
            >
              {z}×
            </button>
          ))}
        </div>

        {/* Nad palcem */}
        <button
          onClick={() => setEdgeMode((v) => !v)}
          style={{
            border: 'none',
            borderRadius: 9999,
            padding: '6px 14px',
            fontSize: 11.5,
            fontWeight: 600,
            lineHeight: 1.15,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: edgeMode ? '#10b981' : '#f1f5f9',
            color: edgeMode ? '#ffffff' : '#475569',
          }}
        >
          <span>👆</span>
          <span style={{ textAlign: 'left' }}>Nad<br />palcem</span>
        </button>

        {/* Żyroskop */}
        <button
          onClick={enableGyro}
          style={{
            border: 'none',
            borderRadius: 9999,
            padding: '9px 14px',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: gyroState === 'on' ? '#0f172a' : '#f1f5f9',
            color: gyroState === 'on' ? '#ffffff' : '#334155',
            whiteSpace: 'nowrap',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: gyroState === 'on' ? '#10b981' : gyroState === 'blocked' ? '#ef4444' : '#38bdf8',
            }}
          />
          <span>Żyroskop</span>
        </button>

        {/* Symulacja światła */}
        <button
          onClick={() => setSimLight((v) => !v)}
          style={{
            border: 'none',
            borderRadius: 9999,
            padding: '6px 14px',
            fontSize: 11.5,
            fontWeight: 600,
            lineHeight: 1.15,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: simLight ? '#f59e0b' : '#fef3c7',
            color: simLight ? '#ffffff' : '#92400e',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: simLight ? '#ffffff' : '#f59e0b',
            }}
          />
          <span style={{ textAlign: 'left' }}>Symulacja<br />światła</span>
        </button>
      </div>
    </div>
  );
}
