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
  mainMap: google.maps.Map | null;
  onPointActivate?: (point: LupaPoint) => void;
  /** Opcjonalnie: przekazanie kliknięcia w pusty teren mapy */
  onMapTap?: (x: number, y: number) => void;
}

export default function SprytoLupaOverlay({
  points,
  mainMap,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const causticRef = useRef<HTMLDivElement | null>(null);
  const lensMapContainerRef = useRef<HTMLDivElement | null>(null);
  const primaryReflectionRef = useRef<HTMLDivElement | null>(null);
  const secondaryReflectionRef = useRef<HTMLDivElement | null>(null);
  const syncLensMapRef = useRef<(x: number, y: number) => void>(() => {});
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

  useEffect(() => {
    const lensContainer = lensMapContainerRef.current;
    if (!mainMap || !lensContainer) return;

    const lensMap = new google.maps.Map(lensContainer, {
      center: mainMap.getCenter()?.toJSON() ?? { lat: 50.967, lng: 16.615 },
      zoom: Math.min(21, (mainMap.getZoom() ?? 12) + 2),
      mapTypeId: "satellite",
      disableDefaultUI: true,
      gestureHandling: "none",
      clickableIcons: false,
      keyboardShortcuts: false,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl: false,
      rotateControl: false,
      scaleControl: false,
    });
    const projectionOverlay = new google.maps.OverlayView();
    projectionOverlay.setMap(mainMap);
    let syncFrame = 0;
    let pendingX = 0;
    let pendingY = 0;

    const synchronize = () => {
      syncFrame = 0;
      const projection = projectionOverlay.getProjection();
      const mapDiv = mainMap.getDiv();
      if (!projection || !mapDiv) return;
      const mapRect = mapDiv.getBoundingClientRect();
      const position = projection.fromContainerPixelToLatLng(
        new google.maps.Point(pendingX - mapRect.left, pendingY - mapRect.top)
      );
      if (!position) return;
      lensMap.setCenter(position);
      lensMap.setZoom(Math.min(21, (mainMap.getZoom() ?? 12) + 2));
    };
    const scheduleSync = (x: number, y: number) => {
      pendingX = x;
      pendingY = y;
      if (syncFrame) cancelAnimationFrame(syncFrame);
      syncFrame = requestAnimationFrame(synchronize);
    };
    syncLensMapRef.current = scheduleSync;

    const mainListeners = [
      mainMap.addListener("bounds_changed", () => synchronize()),
      mainMap.addListener("zoom_changed", () => synchronize()),
      mainMap.addListener("heading_changed", () => synchronize()),
      mainMap.addListener("tilt_changed", () => synchronize()),
    ];

    return () => {
      mainListeners.forEach((listener) => listener.remove());
      if (syncFrame) cancelAnimationFrame(syncFrame);
      projectionOverlay.setMap(null);
      syncLensMapRef.current = () => {};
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
    const lens = lensRef.current;
    const caustic = causticRef.current;
    const primaryReflection = primaryReflectionRef.current;
    const secondaryReflection = secondaryReflectionRef.current;
    if (!canvas || !lens || !caustic || !primaryReflection || !secondaryReflection) return;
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

    const surface = {
      stretch: 0,
      stretchVelocity: 0,
      tremor: 0,
      tremorVelocity: 0,
    };
    let animId = 0;
    let t = 0;
    let lastHudUpdate = 0;
    let previousTime = performance.now();
    let previousVx = 0;
    let previousVy = 0;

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

    const loop = (time: number) => {
      const dt = Math.min(1 / 30, Math.max(1 / 240, (time - previousTime) / 1000));
      previousTime = time;
      t += dt * 1.92;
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

      ctx.clearRect(0, 0, W, H);

      const speed = Math.hypot(drop.vx, drop.vy);
      const moveAngle = Math.atan2(drop.vy, drop.vx);
      const velocityChange = Math.hypot(drop.vx - previousVx, drop.vy - previousVy);
      const previousSpeed = Math.hypot(previousVx, previousVy);
      const directionDot = speed > 0.25 && previousSpeed > 0.25
        ? (drop.vx * previousVx + drop.vy * previousVy) / (speed * previousSpeed)
        : 1;
      if (velocityChange > 3.2 || directionDot < -0.2) {
        surface.tremorVelocity += Math.min(4.8, velocityChange * 0.09 + (1 - directionDot) * 0.85);
      }
      previousVx = drop.vx;
      previousVy = drop.vy;

      const flow = Math.min(1, speed / 16);
      const stretchTarget = flow * 0.105;
      const surfaceStiffness = 150;
      const surfaceDamping = 19;
      const stretchAcceleration =
        (stretchTarget - surface.stretch) * surfaceStiffness -
        surface.stretchVelocity * surfaceDamping;
      surface.stretchVelocity += stretchAcceleration * dt;
      surface.stretch += surface.stretchVelocity * dt;

      const tremorAcceleration =
        -surface.tremor * 175 -
        surface.tremorVelocity * 17;
      surface.tremorVelocity += tremorAcceleration * dt;
      surface.tremor += surface.tremorVelocity * dt;
      const surfaceTremor = Math.max(-0.055, Math.min(0.055, surface.tremor * 0.018));

      // Kąt wirtualnego światła (żyroskop lub symulacja)
      const lightAngle = simLightRef.current
        ? t * 0.7
        : gyroRef.current.hasEvent
          ? Math.atan2(gyroRef.current.beta - 35, gyroRef.current.gamma)
          : -Math.PI * 0.72;

      const directionX = Math.cos(moveAngle);
      const directionY = Math.sin(moveAngle);
      const breath = Math.sin(t * 1.35) * 2.2;
      const tremorRadius = surfaceTremor * 100;
      const directionalRadius = surface.stretch * 72;
      const radiusValues = [
        50 - directionX * directionalRadius - directionY * directionalRadius + breath + tremorRadius,
        50 + directionX * directionalRadius - directionY * directionalRadius - breath - tremorRadius,
        50 + directionX * directionalRadius + directionY * directionalRadius + breath + tremorRadius * 0.6,
        50 - directionX * directionalRadius + directionY * directionalRadius - breath - tremorRadius * 0.6,
        50 + directionY * directionalRadius - directionX * directionalRadius - tremorRadius * 0.5,
        50 - directionY * directionalRadius + directionX * directionalRadius + tremorRadius * 0.5,
        50 - directionY * directionalRadius - directionX * directionalRadius - tremorRadius,
        50 + directionY * directionalRadius + directionX * directionalRadius + tremorRadius,
      ].map((value) => `${Math.max(40, Math.min(60, value)).toFixed(2)}%`);

      lens.style.width = `${drop.r * 2}px`;
      lens.style.height = `${drop.r * 2}px`;
      lens.style.borderRadius = `${radiusValues.slice(0, 4).join(' ')} / ${radiusValues.slice(4).join(' ')}`;
      lens.style.transform = [
        `translate3d(${drop.x}px, ${drop.y}px, 0)`,
        'translate(-50%, -50%)',
        `rotate(${moveAngle}rad)`,
        `scaleX(${(1 + surface.stretch).toFixed(4)})`,
        `scaleY(${(1 - surface.stretch * 0.58 + Math.abs(surfaceTremor)).toFixed(4)})`,
      ].join(' ');
      caustic.style.width = `${drop.r * 2.25}px`;
      caustic.style.height = `${drop.r * 2.25}px`;
      caustic.style.transform = [
        `translate3d(${drop.x + 8}px, ${drop.y + 12}px, 0)`,
        'translate(-50%, -50%)',
        `rotate(${moveAngle}rad)`,
        `scale(${(1 + surface.stretch * 0.55).toFixed(4)})`,
      ].join(' ');
      syncLensMapRef.current(drop.x, drop.y);

      const lightX = 50 + Math.cos(lightAngle) * 18;
      const lightY = 31 + Math.sin(lightAngle) * 10;
      const gyroX = (gyroRef.current.gamma || 0) * 0.1;
      const gyroY = (gyroRef.current.beta || 0) * 0.025;
      primaryReflection.style.background = `radial-gradient(ellipse at ${lightX.toFixed(1)}% ${lightY.toFixed(1)}%, rgba(255,255,255,0.88) 0%, rgba(255,255,255,0.46) 5%, rgba(255,255,255,0.08) 12%, transparent 30%)`;
      primaryReflection.style.transform = `rotate(${-moveAngle + 0.28}rad) translate(${gyroX.toFixed(2)}px, ${gyroY.toFixed(2)}px)`;
      secondaryReflection.style.transform = `rotate(${-moveAngle - 0.18}rad) translate(${(-gyroX * 0.48).toFixed(2)}px, ${(-gyroY * 0.36).toFixed(2)}px)`;

      // Fala po kliknięciu punktu wewnątrz kropli
      if (drop.rippleT > 0) {
        const rippleRadius = Math.max(8, (1 - drop.rippleT) * drop.r * 0.9);
        const ripple = ctx.createRadialGradient(
          drop.rippleX,
          drop.rippleY,
          rippleRadius * 0.55,
          drop.rippleX,
          drop.rippleY,
          rippleRadius
        );
        ripple.addColorStop(0, 'rgba(255,255,255,0)');
        ripple.addColorStop(0.72, `rgba(255,255,255,${drop.rippleT * 0.12})`);
        ripple.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = ripple;
        ctx.beginPath();
        ctx.arc(drop.rippleX, drop.rippleY, rippleRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Mikro-etykieta, gdy kropla stoi nad punktem
      if (drop.lockedPoint) {
        ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(255,255,255,0.9)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1;
        ctx.fillText(drop.lockedPoint.label, drop.x, drop.y + drop.r * 0.68);
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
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
  }, [onMapTap, onPointActivate]);

  return (
    <div className="pointer-events-none fixed inset-0 z-30 select-none">
      <div
        ref={causticRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-10"
        style={{
          width: 350,
          height: 350,
          borderRadius: '50%',
          background:
            'radial-gradient(ellipse at 64% 73%, rgba(255,255,255,0.45) 0%, rgba(244,255,250,0.2) 13%, rgba(255,255,255,0.07) 25%, transparent 48%)',
          filter: 'blur(5px)',
          mixBlendMode: 'screen',
          opacity: 0.68,
          transformOrigin: '50% 50%',
          willChange: 'transform',
        }}
      />

      <div
        ref={lensRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-20 overflow-hidden"
        style={{
          width: 156,
          height: 156,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          boxShadow:
            '6px 14px 22px rgba(0,0,0,0.42), inset 0 0 2px rgba(0,0,0,0.35), inset 0 2px 6px rgba(255,255,255,0.65), inset 0 -6px 14px rgba(0,0,0,0.28)',
          transformOrigin: '50% 50%',
          willChange: 'transform, border-radius, width, height',
        }}
      >
        <div
          ref={lensMapContainerRef}
          className="pointer-events-none absolute inset-[-6%]"
          style={{
            transform: 'scale(1.06)',
            transformOrigin: '50% 50%',
            filter: 'brightness(1.035) contrast(1.04) saturate(1.05)',
          }}
        />
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, transparent 53%, rgba(2,12,9,0.05) 67%, rgba(1,8,6,0.28) 100%)',
            boxShadow:
              'inset 0 0 2px rgba(0,0,0,0.35), inset 0 2px 6px rgba(255,255,255,0.65), inset 0 -6px 14px rgba(0,0,0,0.28)',
          }}
        />
        <div
          ref={primaryReflectionRef}
          className="pointer-events-none absolute inset-[-16%]"
          style={{
            background:
              'radial-gradient(ellipse at 30% 24%, rgba(255,255,255,0.88) 0%, rgba(255,255,255,0.46) 5%, rgba(255,255,255,0.08) 12%, transparent 30%)',
            filter: 'blur(1px)',
            mixBlendMode: 'screen',
            opacity: 0.92,
            willChange: 'transform, background',
          }}
        />
        <div
          ref={secondaryReflectionRef}
          className="pointer-events-none absolute bottom-[7%] right-[4%] h-[24%] w-[15%]"
          style={{
            background:
              'radial-gradient(ellipse at 65% 62%, rgba(255,255,255,0.62) 0%, rgba(235,255,250,0.2) 30%, transparent 72%)',
            filter: 'blur(1px)',
            mixBlendMode: 'screen',
            opacity: 0.72,
            willChange: 'transform',
          }}
        />
      </div>

      <canvas
        ref={canvasRef}
        className="pointer-events-auto relative z-30 h-full w-full touch-none"
      />

      {/* Górny pasek intencji + ΣA */}
      <div className="pointer-events-auto fixed left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-white/85 px-3 py-1.5 text-xs shadow-lg backdrop-blur-md">
        {(['all', 'dzialki', 'energia', 'natura'] as IntentCategory[]).map((cat) => (
          <button
            style={{ border: 'none', outline: 'none' }}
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
          <span
            className="hidden font-mono text-[11px] text-slate-600 sm:inline"
            style={{ textShadow: '0 1px 3px rgba(255,255,255,0.9)' }}
          >
            · {activePointName}
          </span>
        )}
      </div>

      {/* Dolny pasek sterowania */}
      <div className="pointer-events-auto fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white/85 px-3 py-1.5 text-xs shadow-lg backdrop-blur-md">
        <button
          style={{ border: 'none', outline: 'none' }}
          onClick={() => setEdgeMode((v) => !v)}
          className={`rounded-full px-3 py-1 font-medium ${
            edgeMode ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
          }`}
        >
          Nad palcem: {edgeMode ? 'ON' : 'OFF'}
        </button>

        <button
          style={{ border: 'none', outline: 'none' }}
          onClick={enableGyro}
          className="rounded-full bg-slate-100 px-3 py-1 font-medium text-slate-800 hover:bg-slate-200"
        >
          Żyroskop: {gyroState === 'on' ? 'ON' : gyroState === 'blocked' ? 'Zablok.' : 'OFF'}
        </button>

        <button
          style={{ border: 'none', outline: 'none' }}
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
