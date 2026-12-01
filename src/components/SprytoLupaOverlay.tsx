'use client';

import React, { useEffect, useRef, useState } from 'react';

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
  mainMap?: google.maps.Map | null;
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
  mainMap = null,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const lensMapContainerRef = useRef<HTMLDivElement | null>(null);
  const syncLensMapRef = useRef<(x: number, y: number) => void>(() => {});
  const resetLensRef = useRef<() => void>(() => {});
  const isPressedRef = useRef(false);
  const pressStartedAtRef = useRef(0);
  const pressDepthRef = useRef(0);
  const lastAppliedZoomRef = useRef<number | null>(null);
  const [intent, setIntent] = useState<IntentCategory>('all');
  const [edgeMode, setEdgeMode] = useState(true);
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [sigmaDisplay, setSigmaDisplay] = useState('0.00');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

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
    lastAppliedZoomRef.current = null;
    let frame = 0;
    let pendingX = 0;
    let pendingY = 0;

    const synchronize = () => {
      frame = 0;
      const projection = projectionOverlay.getProjection();
      const mainMapDiv = mainMap.getDiv();
      if (!projection || !mainMapDiv) return;
      const mainRect = mainMapDiv.getBoundingClientRect();
      const latLngUnderDropCenter = projection.fromContainerPixelToLatLng(
        new google.maps.Point(pendingX - mainRect.left, pendingY - mainRect.top)
      );
      if (!latLngUnderDropCenter) return;
      const mainZoom = mainMap.getZoom() ?? 12;
      lensMap.setCenter(latLngUnderDropCenter);
      const zoomStep = isPressedRef.current
        ? Math.min(
            3,
            Math.floor((performance.now() - pressStartedAtRef.current) / 250)
          )
        : 0;
      const targetZoom = Math.min(
        21,
        mainZoom + 2 + zoomStep
      );
      if (targetZoom !== lastAppliedZoomRef.current) {
        lastAppliedZoomRef.current = targetZoom;
        lensMap.setZoom(targetZoom);
      }
    };

    syncLensMapRef.current = (x, y) => {
      pendingX = x;
      pendingY = y;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(synchronize);
    };
    resetLensRef.current = () => {
      pressStartedAtRef.current = 0;
      const baseZoom = Math.min(21, (mainMap.getZoom() ?? 12) + 2);
      lastAppliedZoomRef.current = baseZoom;
      lensMap.setZoom(baseZoom);
    };
    const listeners = [
      mainMap.addListener('bounds_changed', synchronize),
      mainMap.addListener('zoom_changed', synchronize),
      mainMap.addListener('heading_changed', synchronize),
      mainMap.addListener('tilt_changed', synchronize),
    ];

    return () => {
      listeners.forEach((listener) => listener.remove());
      if (frame) cancelAnimationFrame(frame);
      projectionOverlay.setMap(null);
      lastAppliedZoomRef.current = null;
      syncLensMapRef.current = () => {};
      resetLensRef.current = () => {};
      google.maps.event.clearInstanceListeners(lensMap);
    };
  }, [mainMap]);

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
    const releasePress = () => {
      isPressedRef.current = false;
      pressDepthRef.current = 0;
      resetLensRef.current();
    };
    window.addEventListener('pointerup', releasePress);
    window.addEventListener('pointercancel', releasePress);
    window.addEventListener('touchend', releasePress);
    window.addEventListener('touchcancel', releasePress);
    window.addEventListener('blur', releasePress);
    return () => {
      window.removeEventListener('pointerup', releasePress);
      window.removeEventListener('pointercancel', releasePress);
      window.removeEventListener('touchend', releasePress);
      window.removeEventListener('touchcancel', releasePress);
      window.removeEventListener('blur', releasePress);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const lens = lensRef.current;
    const lensMapContainer = lensMapContainerRef.current;
    if (!canvas || !lens || !lensMapContainer) return;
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
      pressure: 0.5,
      pressing: false,
      grabbedEdge: false,
      indentStrength: 0,
      indentAngle: Math.PI * 0.5,
      lockedPoint: null as LupaPoint | null,
      activeLayerPoint: null as LupaPoint | null,
      measureRingPoint: null as LupaPoint | null,
    };

    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;
    let previousTime = performance.now();
    let pressDepthVelocity = 0;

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

    const onPointerDown = (e: PointerEvent) => {
      const containerRect = canvas.getBoundingClientRect();
      const px = e.clientX - containerRect.left;
      const py = e.clientY - containerRect.top;
      const dist = Math.hypot(px - drop.x, py - drop.y);
      const hitRadius = drop.r + (edgeModeRef.current ? 44 : 18);

      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;

      if (dist <= hitRadius) {
        e.currentTarget instanceof Element &&
          'setPointerCapture' in e.currentTarget &&
          e.currentTarget.setPointerCapture?.(e.pointerId);
        isPressedRef.current = true;
        pressStartedAtRef.current = performance.now();
        drop.dragging = true;
        drop.pressing = true;
        drop.pressure = e.pressure || 0.5;
        drop.grabbedEdge = dist > drop.r * 0.55;
        drop.pointerId = e.pointerId;
        drop.targetX = null;
        drop.targetY = null;
        drop.lastX = px;
        drop.lastY = py;
        drop.pressure = e.pressure || drop.pressure;
        drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
        drop.indentStrength = 0.7;
      } else {
        // Tap-to-Glide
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
      const desiredY =
        edgeModeRef.current && drop.grabbedEdge ? py - drop.r * 0.96 : py;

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
        triggerPointAction(drop.lockedPoint);
      } else {
        drop.vx *= 1.18;
        drop.vy *= 1.18;
      }

      drop.dragging = false;
      drop.pressing = false;
      isPressedRef.current = false;
      pressDepthRef.current = 0;
      resetLensRef.current();
      drop.pointerId = -1;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    const loop = (time: number) => {
      const dt = Math.min(1 / 30, Math.max(1 / 240, (time - previousTime) / 1000));
      previousTime = time;
      t += 0.032;
      drop.r = getBaseRadius();

      const pressElapsed = Math.max(0, time - drop.downTime - 120);
      const pressureRate = drop.pressure > 0.5
        ? 1 + (drop.pressure - 0.5) * 2.8
        : 1;
      const pressTarget = isPressedRef.current
        ? Math.min(1, pressElapsed / 1000 * pressureRate)
        : 0;
      if (isPressedRef.current) {
        const pressAcceleration =
          (pressTarget - pressDepthRef.current) * 96 -
          pressDepthVelocity * 16;
        pressDepthVelocity += pressAcceleration * dt;
        pressDepthRef.current = Math.max(
          0,
          Math.min(1, pressDepthRef.current + pressDepthVelocity * dt)
        );
      } else {
        pressDepthVelocity = 0;
        pressDepthRef.current +=
          (0 - pressDepthRef.current) * (1 - Math.exp(-dt / 0.11));
        if (pressDepthRef.current < 0.001) pressDepthRef.current = 0;
      }

      if (!drop.dragging) {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 4) {
            drop.x = drop.targetX;
            drop.y = drop.targetY;
            drop.targetX = null;
            drop.targetY = null;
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

        if (bestPoint && bestSigma > 0.52 && Math.hypot(drop.vx, drop.vy) > 0.35) {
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

        const pad = drop.r + 12;
        if (drop.x < pad) { drop.x = pad; drop.vx *= -0.45; }
        if (drop.x > W - pad) { drop.x = W - pad; drop.vx *= -0.45; }
        if (drop.y < pad) { drop.y = pad; drop.vy *= -0.45; }
        if (drop.y > H - pad) { drop.y = H - pad; drop.vy *= -0.45; }

        const now = performance.now();
        if (now - lastHudUpdate > 120) {
          lastHudUpdate = now;
          setSigmaDisplay(bestSigma.toFixed(2));
        }
      }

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

      const speed = Math.hypot(drop.vx, drop.vy);
      const moveAngle = Math.atan2(drop.vy, drop.vx);
      const stretch = Math.min(0.16, speed * 0.0085);

      if (drop.lockedPoint) {
        ctx.save();
        ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(255,255,255,0.9)';
        ctx.shadowBlur = 4;
        ctx.fillText(drop.lockedPoint.label, drop.x, drop.y + drop.r * 0.68);
        ctx.restore();
      }

      const screenRect = canvas.getBoundingClientRect();
      const screenX = screenRect.left + drop.x;
      const screenY = screenRect.top + drop.y;
      const organicMorph = Math.min(
        10,
        stretch * drop.r * 0.11 + (1 + Math.sin(t * 1.3)) * 1.1
      );
      const vertical = Math.sin(moveAngle);
      const horizontal = Math.cos(moveAngle);
      const radii = [
        50 - horizontal * organicMorph,
        50 + horizontal * organicMorph,
        50 + vertical * organicMorph,
        50 - vertical * organicMorph,
        50 - vertical * organicMorph,
        50 + vertical * organicMorph,
        50 + horizontal * organicMorph,
        50 - horizontal * organicMorph,
      ].map((value) => `${Math.max(38, Math.min(62, value)).toFixed(2)}%`);

      lens.style.width = `${drop.r * 2}px`;
      lens.style.height = `${drop.r * 2}px`;
      lens.style.borderRadius = `${radii.slice(0, 4).join(' ')} / ${radii.slice(4).join(' ')}`;
      lens.style.transform = `translate3d(${screenX}px, ${screenY}px, 0) translate(-50%, -50%)`;
      lensMapContainer.style.transform = 'none';
      syncLensMapRef.current(screenX, screenY);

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
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 40,
        pointerEvents: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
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
          overflow: 'hidden',
          isolation: 'isolate',
          border: 'none',
          borderRadius: '50%',
          background: 'transparent',
          boxShadow:
            'inset 0 0 2px rgba(0,0,0,0.34), inset 0 2px 6px rgba(255,255,255,0.68), inset 0 -5px 13px rgba(0,0,0,0.24), 0 11px 24px rgba(0,0,0,0.24)',
          pointerEvents: 'none',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          WebkitMaskImage: '-webkit-radial-gradient(white, black)',
          transform: 'translateZ(0)',
          transformOrigin: 'center center',
          willChange: 'transform, width, height, border-radius',
        }}
      >
        <div
          ref={lensMapContainerRef}
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            transform: 'none',
            willChange: 'transform',
          }}
        />
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            boxShadow:
              'inset 0 0 2px rgba(0,0,0,0.34), inset 0 2px 6px rgba(255,255,255,0.68), inset 0 -5px 13px rgba(0,0,0,0.24)',
          }}
        />
      </div>
      <canvas
        ref={canvasRef}
        style={{
          position: 'relative',
          zIndex: 2,
          width: '100%',
          height: '100%',
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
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
      {statusMsg && (
        <div style={{ ...pillStyle, top: 56, background: '#0f172a', color: '#fff', border: 'none' }}>
          {statusMsg}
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
          v4.6
        </span>
      </div>
    </div>
  );
}
