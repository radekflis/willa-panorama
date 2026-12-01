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
  mainMap?: google.maps.Map | null;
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

const LAYERS_ENABLED = false;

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
  mainMap = null,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = canvasRef;
  const lensRef = useRef<HTMLDivElement | null>(null);
  const lensMapContainerRef = useRef<HTMLDivElement | null>(null);
  const syncLensMapRef = useRef<(x: number, y: number) => void>(() => {});

  const [intent, setIntent] = useState<IntentCategory>('dzialki');
  const [sizeMode, setSizeMode] = useState<'ipad' | 'phone'>('ipad');
  const [zoom, setZoom] = useState<1.8 | 2.4 | 3.2>(1.8);
  const [edgeMode, setEdgeMode] = useState(true);
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [sigmaDisplay, setSigmaDisplay] = useState('0.00');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Wszystkie propsy i stany w refach — pętla fizyki NIGDY się nie resetuje
  const intentRef = useRef(intent);
  const sizeModeRef = useRef(sizeMode);
  const edgeModeRef = useRef(edgeMode);
  const pointsRef = useRef<LupaPoint[]>(points ?? []);
  const hasExternalPointsRef = useRef(Boolean(points && points.length > 0));
  const onPointActivateRef = useRef(onPointActivate);
  const onMapTapRef = useRef(onMapTap);

  useEffect(() => { intentRef.current = intent; }, [intent]);
  useEffect(() => { sizeModeRef.current = sizeMode; }, [sizeMode]);
  useEffect(() => { edgeModeRef.current = edgeMode; }, [edgeMode]);
  useEffect(() => { onPointActivateRef.current = onPointActivate; }, [onPointActivate]);
  useEffect(() => { onMapTapRef.current = onMapTap; }, [onMapTap]);
  useEffect(() => {
    if (LAYERS_ENABLED && points && points.length > 0) {
      hasExternalPointsRef.current = true;
      pointsRef.current = points;
    } else if (!LAYERS_ENABLED) {
      hasExternalPointsRef.current = false;
      pointsRef.current = [];
    }
  }, [points]);

  const gyroRef = useRef({
    beta: 35,
    gamma: 0,
    baseBeta: 35,
    baseGamma: 0,
    calibrated: false,
    active: false,
    hasEvent: false,
  });

  useEffect(() => {
    const lensContainer = lensMapContainerRef.current;
    if (!mainMap || !lensContainer) return;

    const lensMap = new google.maps.Map(lensContainer, {
      center: mainMap.getCenter()?.toJSON() ?? { lat: 50.967, lng: 16.615 },
      zoom: Math.min(21, (mainMap.getZoom() ?? 12) + 2),
      mapTypeId: 'satellite',
      disableDefaultUI: true,
      gestureHandling: 'none',
      clickableIcons: false,
      keyboardShortcuts: false,
    });
    const projectionOverlay = new google.maps.OverlayView();
    projectionOverlay.setMap(mainMap);
    let projectionFrame = 0;
    let pendingX = 0;
    let pendingY = 0;

    const synchronizeLens = () => {
      projectionFrame = 0;
      const projection = projectionOverlay.getProjection();
      const mapDiv = mainMap.getDiv();
      if (!projection || !mapDiv) return;
      const mapRect = mapDiv.getBoundingClientRect();
      const center = projection.fromContainerPixelToLatLng(
        new google.maps.Point(pendingX - mapRect.left, pendingY - mapRect.top)
      );
      if (!center) return;
      lensMap.setCenter(center);
      const targetZoom = Math.min(21, (mainMap.getZoom() ?? 12) + 2);
      if (lensMap.getZoom() !== targetZoom) lensMap.setZoom(targetZoom);
    };
    syncLensMapRef.current = (x, y) => {
      pendingX = x;
      pendingY = y;
      if (projectionFrame) cancelAnimationFrame(projectionFrame);
      projectionFrame = requestAnimationFrame(synchronizeLens);
    };
    const listeners = [
      mainMap.addListener('bounds_changed', synchronizeLens),
      mainMap.addListener('zoom_changed', synchronizeLens),
    ];

    return () => {
      listeners.forEach((listener) => listener.remove());
      if (projectionFrame) cancelAnimationFrame(projectionFrame);
      projectionOverlay.setMap(null);
      syncLensMapRef.current = () => {};
      google.maps.event.clearInstanceListeners(lensMap);
    };
  }, [mainMap]);

  const enableGyro = async () => {
    if (gyroState === 'on') {
      gyroRef.current.active = false;
      gyroRef.current.calibrated = false;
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
      gyroRef.current.calibrated = false;
      setGyroState('on');
      setTimeout(() => {
        if (!gyroRef.current.hasEvent) {
          setGyroState('blocked');
          setToastMsg('Brak odczytu z czujnika — włącz Symulację światła');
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
        if (!gyroRef.current.calibrated) {
          gyroRef.current.baseBeta = e.beta;
          gyroRef.current.baseGamma = e.gamma;
          gyroRef.current.calibrated = true;
        }
        gyroRef.current.beta = e.beta;
        gyroRef.current.gamma = e.gamma;
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  // Główna pętla fizyki v4.5 — uruchamiana TYLKO RAZ ([])
  useEffect(() => {
    const canvas = canvasRef.current;
    const lens = lensRef.current;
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
      if (LAYERS_ENABLED && !hasExternalPointsRef.current) {
        pointsRef.current = getDefaultPoints(W, H);
      } else if (!LAYERS_ENABLED) {
        pointsRef.current = [];
      }
    };
    resize();
    window.addEventListener('resize', resize);

    const getTargetRadius = () => (sizeModeRef.current === 'ipad' ? 78 : 49.5);

    const drop = {
      x: W * 0.5,
      y: H * 0.5,
      vx: 0,
      vy: 0,
      r: getTargetRadius(),
      // Tap-to-Glide
      targetX: null as number | null,
      targetY: null as number | null,
      // Przeciąganie 60fps
      dragging: false,
      pointerId: -1,
      activePointer: false,
      pointerX: W * 0.5,
      pointerY: H * 0.5,
      downTime: 0,
      downX: 0,
      downY: 0,
      // Fizyka powierzchni cieczy (v4.5)
      indentStrength: 0,
      indentAngle: Math.PI * 0.5,
      wobbleEnergy: 0,
      wobblePhase: 0,
      moveAngle: 0,
      smoothSpeed: 0,
      lockedPoint: null as LupaPoint | null,
      wasLockedId: null as string | null,
      activeLayerPoint: null as LupaPoint | null,
      measureRingPoint: null as LupaPoint | null,
    };

    const VERTS = 72;
    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;
    let lastTime = performance.now();

    const clampVelocity = () => {
      const maxSpeed = 2400;
      const speed = Math.hypot(drop.vx, drop.vy);
      if (speed <= maxSpeed) return;
      const ratio = maxSpeed / speed;
      drop.vx *= ratio;
      drop.vy *= ratio;
    };

    const computeSigmaA = (p: LupaPoint, dist: number, r: number) => {
      const currentIntent = intentRef.current;
      const intentMatch =
        currentIntent === 'all' ? 0.84 : p.category === currentIntent ? 1.0 : 0.14;
      const proximity = Math.max(0, 1 - dist / (r * 2.5));
      const speed = Math.hypot(drop.vx, drop.vy);
      const calmFactor = Math.max(0.25, 1 - speed / 26);
      const raw = intentMatch * 0.58 + proximity * 0.32 + calmFactor * 0.1;
      return Math.min(1, Math.max(0, raw * intentMatch + proximity * 0.3));
    };

    const triggerPointAction = (pt: LupaPoint) => {
      if (!LAYERS_ENABLED && pt.actionType !== 'native') return;
      onPointActivateRef.current?.(pt);
      if (LAYERS_ENABLED && pt.actionType === 'layer') {
        drop.activeLayerPoint = drop.activeLayerPoint?.id === pt.id ? null : pt;
        setToastMsg(`◈ WARSTWA: ${pt.label}`);
      } else if (LAYERS_ENABLED && pt.actionType === 'native') {
        drop.measureRingPoint = drop.measureRingPoint?.id === pt.id ? null : pt;
        setToastMsg(`◎ POMIAR 100m / 250m: ${pt.label}`);
      } else if (pt.actionType === 'link') {
        setToastMsg(`↗ LINK: ${pt.label}`);
        if (pt.payload) window.open(pt.payload, '_blank', 'noopener,noreferrer');
      }
      setTimeout(() => setToastMsg(null), 2600);
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect() ?? canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dist = Math.hypot(px - drop.x, py - drop.y);
      const hitRadius = drop.r + (edgeModeRef.current ? 46 : 20);

      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;
      drop.activePointer = true;
      mainMap?.setOptions({ gestureHandling: 'none' });

      if (dist <= hitRadius) {
        e.preventDefault();
        drop.dragging = true;
        drop.pointerId = e.pointerId;
        drop.targetX = px;
        drop.targetY = edgeModeRef.current ? py - 48 : py;
        drop.pointerX = px;
        drop.pointerY = py;

        drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
        drop.indentStrength = 0.85;
        canvas.setPointerCapture(e.pointerId);
      } else {
        // Tap-to-Glide: wołanie kropli w dowolny punkt mapy
        drop.targetX = px;
        drop.targetY = py;
        drop.pointerId = e.pointerId;
        canvas.setPointerCapture(e.pointerId);
        onMapTapRef.current?.(px, py);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!drop.activePointer || e.pointerId !== drop.pointerId) return;
      e.preventDefault();
      const rect = containerRef.current?.getBoundingClientRect() ?? canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      drop.pointerX = px;
      drop.pointerY = py;
      drop.targetX = px;
      drop.targetY = edgeModeRef.current ? py - 48 : py;
      drop.dragging = true;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!drop.activePointer || e.pointerId !== drop.pointerId) return;
      const now = performance.now();
      const elapsed = now - drop.downTime;
      const moved = Math.hypot(drop.pointerX - drop.downX, drop.pointerY - drop.downY);

      if (elapsed < 260 && moved < 12 && drop.lockedPoint) {
        triggerPointAction(drop.lockedPoint);
      }

      drop.dragging = false;
      drop.activePointer = false;
      drop.pointerId = -1;
      mainMap?.setOptions({ gestureHandling: 'greedy' });
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    const loop = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      t += dt * 2.25;
      const targetR = getTargetRadius();
      drop.r += (targetR - drop.r) * 0.14;

      let bestSigma = 0;

      if (drop.dragging) {
        const desiredX = drop.targetX ?? drop.pointerX;
        const desiredY = drop.targetY ?? drop.pointerY;
        const stiffness = 140;
        const damping = 22;
        const ax = stiffness * (desiredX - drop.x) - damping * drop.vx;
        const ay = stiffness * (desiredY - drop.y) - damping * drop.vy;
        drop.vx += ax * dt;
        drop.vy += ay * dt;
        clampVelocity();
        drop.x += drop.vx * dt;
        drop.y += drop.vy * dt;

        drop.indentAngle = Math.atan2(drop.pointerY - drop.y, drop.pointerX - drop.x);
        drop.indentStrength += (0.95 - drop.indentStrength) * 0.22;

        // Sprawdzenie, czy w trakcie prowadzenia kropla stoi nad punktem
        for (const p of pointsRef.current) {
          const d = Math.hypot(p.x - drop.x, p.y - drop.y);
          if (d < drop.r * 1.1) {
            const s = computeSigmaA(p, d, drop.r);
            if (s > bestSigma) {
              bestSigma = s;
              drop.lockedPoint = d < drop.r * 0.85 ? p : null;
            }
          }
        }
      } else {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          // Tap-to-Glide: płynne dopływanie po powierzchni mapy
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          const speed = Math.hypot(drop.vx, drop.vy);
          if (dist < 0.8 && speed < 0.2) {
            drop.x = drop.targetX;
            drop.y = drop.targetY;
            drop.targetX = null;
            drop.targetY = null;
            drop.vx = 0;
            drop.vy = 0;
          } else {
            const stiffness = 140;
            const damping = 22;
            drop.vx += (stiffness * dx - damping * drop.vx) * dt;
            drop.vy += (stiffness * dy - damping * drop.vy) * dt;
            clampVelocity();
          }
        } else {
          // Żyroskopowy poślizg
          if (gyroRef.current.active && gyroRef.current.hasEvent) {
            const dg = (gyroRef.current.gamma - gyroRef.current.baseGamma) * 0.022;
            const db = (gyroRef.current.beta - gyroRef.current.baseBeta) * 0.022;
            drop.vx += dg * 60 * dt;
            drop.vy += db * 60 * dt;
          }
          // Niskie tarcie nad pustą mapą — kropla swobodnie płynie!
          const drag = Math.exp(-1.8 * dt);
          drop.vx *= drag;
          drop.vy *= drag;
        }

        // Silnik Intencji & Super Sumy Asertywnej (ΣA)
        let bestPoint: LupaPoint | null = null;
        for (const p of LAYERS_ENABLED ? pointsRef.current : []) {
          const d = Math.hypot(p.x - drop.x, p.y - drop.y);
          if (d < drop.r * 2.4) {
            const s = computeSigmaA(p, d, drop.r);
            if (s > bestSigma) {
              bestSigma = s;
              bestPoint = p;
            }
          }
        }

        if (LAYERS_ENABLED && bestPoint && bestSigma > 0.52) {
          const dx = bestPoint.x - drop.x;
          const dy = bestPoint.y - drop.y;
          const d = Math.hypot(dx, dy);
          // Wyhamowywanie i miękkie centrowanie nad dopasowanym punktem
          const pull = (bestSigma - 0.5) * 0.16;
          drop.vx = drop.vx * (1 - pull * 1.45) + dx * pull * 0.28;
          drop.vy = drop.vy * (1 - pull * 1.45) + dy * pull * 0.28;
          drop.lockedPoint = d < drop.r * 0.88 ? bestPoint : null;

          // Fala osiadania przy złapaniu punktu
          if (drop.lockedPoint && drop.wasLockedId !== drop.lockedPoint.id) {
            drop.wasLockedId = drop.lockedPoint.id;
          }
        } else {
          drop.lockedPoint = null;
          drop.wasLockedId = null;
        }

        clampVelocity();
        drop.x += drop.vx * dt;
        drop.y += drop.vy * dt;

        // Sprężyste odbicie od krawędzi ekranu z falowaniem kropli
        const pad = drop.r + 14;
        const topPad = drop.r + 64;
        const botPad = drop.r + 74;
        if (drop.x < pad) {
          drop.x = pad;
          drop.vx = 0;
        } else if (drop.x > W - pad) {
          drop.x = W - pad;
          drop.vx = 0;
        }
        if (drop.y < topPad) {
          drop.y = topPad;
          drop.vy = 0;
        } else if (drop.y > H - botPad) {
          drop.y = H - botPad;
          drop.vy = 0;
        }
      }

      // Wzbudzanie fal kapilarnych od przyspieszenia (bezwładność cieczy!)
      const speed = Math.hypot(drop.vx, drop.vy);
      const surfaceTarget = speed < 0.2
        ? 0
        : Math.min(0.03, speed / 2400 * 0.03);
      drop.wobbleEnergy +=
        (surfaceTarget - drop.wobbleEnergy) *
        (1 - Math.exp(-dt * (surfaceTarget > drop.wobbleEnergy ? 5 : 11)));
      if (drop.wobbleEnergy < 0.00005) drop.wobbleEnergy = 0;
      drop.wobblePhase += speed > 0.2 ? dt * 1.8 : 0;
      drop.smoothSpeed += (speed - drop.smoothSpeed) * 0.18;
      if (speed > 0.25) {
        const targetAngle = Math.atan2(drop.vy, drop.vx);
        let diff = targetAngle - drop.moveAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        drop.moveAngle += diff * 0.22;
      }

      const hudNow = performance.now();
      if (hudNow - lastHudUpdate > 100) {
        lastHudUpdate = hudNow;
        setSigmaDisplay(bestSigma.toFixed(2));
      }

      // --- RYSOWANIE ---
      ctx.clearRect(0, 0, W, H);

      // Aktywna warstwa
      if (LAYERS_ENABLED && drop.activeLayerPoint) {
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
      if (LAYERS_ENABLED && drop.measureRingPoint) {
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

      // Punkty orientacyjne
      for (const p of LAYERS_ENABLED ? pointsRef.current : []) {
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

      // 72-wierzchołkowa kropla wody 3D (z zachowaniem objętości i asymetrią kąta zwilżania)
      const stretch = Math.min(0.03, drop.smoothSpeed / 2400 * 0.03);
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < VERTS; i++) {
        const a = (i / VERTS) * Math.PI * 2;

        // Żywe fale kapilarne m=2, 3, 4 (oddycha w spoczynku + faluje w ruchu)
        const capillary =
          drop.r *
          drop.wobbleEnergy *
          (
            Math.sin(a * 2 + drop.wobblePhase) * 0.48 +
            Math.cos(a * 3 - drop.wobblePhase * 0.72) * 0.28 +
            Math.sin(a * 4 + drop.wobblePhase * 0.38) * 0.14
          );

        // Deformacja ruchu kropli wody: pełniejszy przód, delikatnie zwężony ogon, zachowanie pola
        const rel = a - drop.moveAngle;
        const motionQuad = Math.cos(rel * 2) * stretch * drop.r;
        const contactAsym = Math.cos(rel) * Math.sin(rel) * Math.sin(rel) * stretch * drop.r * 0.38;

        // Fizyczne wgniecenie krawędzi od palca (Gauss + kompensacja objętości)
        let dAngle = a - drop.indentAngle;
        while (dAngle > Math.PI) dAngle -= Math.PI * 2;
        while (dAngle < -Math.PI) dAngle += Math.PI * 2;
        const indent =
          drop.indentStrength * drop.r * 0.04 * Math.exp(-(dAngle * dAngle) / 0.18);
        const bulge = drop.indentStrength * drop.r * 0.008;

        const deformation = Math.max(
          -drop.r * 0.03,
          Math.min(
            drop.r * 0.03,
            capillary + motionQuad - contactAsym - indent + bulge
          )
        );
        const rad = drop.r + deformation;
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

      // Naturalny, miękki cień kontaktowy.
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 20;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 8;
      traceDropPath();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.015)';
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
      ctx.shadowBlur = 5;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2;
      traceDropPath();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.01)';
      ctx.fill();
      ctx.restore();

      // Wnętrze pozostaje krystalicznie przezroczyste.
      ctx.save();
      traceDropPath();
      ctx.clip();

      const surfaceLight = ctx.createLinearGradient(
        drop.x - drop.r,
        drop.y - drop.r,
        drop.x + drop.r,
        drop.y + drop.r
      );
      surfaceLight.addColorStop(0, 'rgba(255,255,255,0.12)');
      surfaceLight.addColorStop(0.45, 'rgba(255,255,255,0)');
      surfaceLight.addColorStop(1, 'rgba(0,0,0,0.06)');
      ctx.fillStyle = surfaceLight;
      ctx.fillRect(drop.x - drop.r - 28, drop.y - drop.r - 28, (drop.r + 28) * 2, (drop.r + 28) * 2);

      // Pierścień aktywnego punktu + ciemna kapsułka w dolnym łuku
      if (LAYERS_ENABLED && drop.lockedPoint) {
        const lp = drop.lockedPoint;
        const col = CATEGORY_COLORS[lp.category];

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

      // Ultracienki menisk bez jasnej obwódki.
      ctx.save();
      traceDropPath();
      const meniscus = ctx.createLinearGradient(
        drop.x,
        drop.y - drop.r,
        drop.x,
        drop.y + drop.r
      );
      meniscus.addColorStop(0, 'rgba(255,255,255,0.22)');
      meniscus.addColorStop(0.22, 'rgba(0,0,0,0.12)');
      meniscus.addColorStop(0.72, 'rgba(0,0,0,0.28)');
      meniscus.addColorStop(1, 'rgba(0,0,0,0.14)');
      ctx.strokeStyle = meniscus;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      if (lens) {
        const rect = canvas.getBoundingClientRect();
        const size = drop.r * 2;
        const horizontalMorph = Math.min(3, drop.wobbleEnergy * 54);
        const verticalMorph = Math.min(3, drop.wobbleEnergy * 38);
        const leftRight = `${50 - horizontalMorph}% ${50 + horizontalMorph}%`;
        const topBottom = `${50 - verticalMorph}% ${50 + verticalMorph}%`;
        lens.style.width = `${size}px`;
        lens.style.height = `${size}px`;
        lens.style.borderRadius =
          `${leftRight} ${leftRight} / ${topBottom} ${topBottom}`;
        lens.style.transform =
          `translate3d(${rect.left + drop.x - size / 2}px, ${rect.top + drop.y - size / 2}px, 0)`;
        syncLensMapRef.current(rect.left + drop.x, rect.top + drop.y);
      }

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
  }, [mainMap]);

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
      <div
        ref={lensRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: 0,
          top: 0,
          width: 156,
          height: 156,
          zIndex: 1,
          opacity: 1,
          overflow: 'hidden',
          isolation: 'isolate',
          border: 'none',
          borderRadius: '50%',
          pointerEvents: 'none',
          background: 'transparent',
          boxShadow:
            '0 10px 26px rgba(0,0,0,0.45), 0 2px 6px rgba(0,0,0,0.35), inset 0 0 0 1px rgba(255,255,255,0.32), inset 0 2px 6px rgba(255,255,255,0.38), inset 0 -4px 10px rgba(0,0,0,0.32)',
          transform: 'translate3d(0,0,0)',
          transformOrigin: 'center center',
          willChange: 'transform, border-radius, width, height',
        }}
      >
        <div
          ref={lensMapContainerRef}
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 1,
            pointerEvents: 'none',
            transform: 'none',
          }}
        />
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 1,
            pointerEvents: 'none',
            background:
              'linear-gradient(145deg, rgba(255,255,255,0.12) 0%, transparent 45%, rgba(0,0,0,0.06) 100%)',
          }}
        />
      </div>
      <canvas
        ref={canvasRef}
        style={{
          position: 'fixed',
          left: 0,
          top: 0,
          inset: 0,
          width: '100vw',
          height: '100vh',
          zIndex: 2,
          pointerEvents: 'auto',
          touchAction: 'none',
        }}
      />

      {/* GÓRNY PASEK INTENCJI + ΣA */}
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

      {/* DOLNY PASEK STEROWANIA */}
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
        <span
          aria-label="Wersja DropLens"
          style={{
            padding: '0 2px',
            color: '#64748b',
            fontFamily: 'ui-monospace, monospace',
            fontSize: 10,
            fontWeight: 700,
          }}
        >
          v4.7-fixed
        </span>
      </div>
    </div>
  );
}
