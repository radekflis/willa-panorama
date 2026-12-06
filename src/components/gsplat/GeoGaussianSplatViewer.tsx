'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

const SPLAT_VERTEX_SHADER = `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (280.0 / max(1.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SPLAT_FRAGMENT_SHADER = `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;
    float gaussian = exp(-r2 * 3.8);
    gl_FragColor = vec4(vColor, gaussian * vAlpha);
  }
`;

function buildProceduralGeoSplats(count = 45000): THREE.BufferGeometry {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const x = (Math.random() - 0.5) * 42;
    const z = (Math.random() - 0.5) * 42;

    // Syntetyczna rzeźba terenu + niecka wyrobiska
    const hill =
      Math.sin(x * 0.16) * Math.cos(z * 0.16) * 2.4 +
      Math.sin(x * 0.42 + z * 0.3) * 0.55;
    const pitDist = Math.hypot(x - 2.5, z + 1.5);
    const pit = pitDist < 7.5 ? -Math.cos((pitDist / 7.5) * (Math.PI / 2)) * 3.2 : 0;
    const surfaceY = hill + pit;

    const layerRoll = Math.random();
    let y = surfaceY;
    let r = 0.18, g = 0.48, b = 0.24; // zieleń powierzchni
    let size = 1.6;
    let alpha = 0.85;

    if (layerRoll < 0.52) {
      // Powierzchnia terenu (fotorealistyczna chmura)
      y = surfaceY + (Math.random() - 0.5) * 0.18;
      if (pit < -0.6) {
        // Odsłonięta glina czerwona w wyrobisku
        r = 0.72 + Math.random() * 0.14;
        g = 0.26 + Math.random() * 0.08;
        b = 0.16 + Math.random() * 0.06;
      } else {
        r = 0.16 + Math.random() * 0.18;
        g = 0.38 + Math.random() * 0.22;
        b = 0.18 + Math.random() * 0.1;
      }
      size = 1.7 + Math.random() * 1.1;
    } else if (layerRoll < 0.82) {
      // Warstwa podpowierzchniowa 1: złoże gliny czerwonej (-1.2m do -4.5m)
      y = surfaceY - 1.2 - Math.random() * 3.3;
      r = 0.82 + Math.random() * 0.12;
      g = 0.22 + Math.random() * 0.1;
      b = 0.14 + Math.random() * 0.08;
      size = 2.0 + Math.random() * 1.4;
      alpha = 0.62;
    } else {
      // Warstwa głęboka: haloizyt / podłoże mineralne (-5m do -9m)
      y = surfaceY - 5.0 - Math.random() * 4.0;
      r = 0.12 + Math.random() * 0.12;
      g = 0.68 + Math.random() * 0.2;
      b = 0.74 + Math.random() * 0.2;
      size = 2.2 + Math.random() * 1.5;
      alpha = 0.52;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;

    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;

    sizes[i] = size;
    alphas[i] = alpha;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geom.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  return geom;
}

// Parser standardowego binarnego formatu .splat (32 bajty na splat: xyz, scale, rgba, rot)
function parseStandardSplatBuffer(buffer: ArrayBuffer): THREE.BufferGeometry {
  const rowBytes = 32;
  const count = Math.min(Math.floor(buffer.byteLength / rowBytes), 250000);
  const f32 = new Float32Array(buffer);
  const u8 = new Uint8Array(buffer);

  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const fOff = i * 8;
    const bOff = i * 32;

    positions[i * 3] = f32[fOff];
    positions[i * 3 + 1] = -f32[fOff + 1];
    positions[i * 3 + 2] = -f32[fOff + 2];

    const sx = f32[fOff + 3];
    const sy = f32[fOff + 4];
    const sz = f32[fOff + 5];
    sizes[i] = Math.max(0.8, Math.min(6.0, (Math.abs(sx) + Math.abs(sy) + Math.abs(sz)) * 12));

    colors[i * 3] = u8[bOff + 24] / 255;
    colors[i * 3 + 1] = u8[bOff + 25] / 255;
    colors[i * 3 + 2] = u8[bOff + 26] / 255;
    alphas[i] = Math.max(0.15, u8[bOff + 27] / 255);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geom.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  geom.center();
  return geom;
}

export default function GeoGaussianSplatViewer() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const pointsRef = useRef<THREE.Points | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);

  const [splatInfo, setSplatInfo] = useState('Scena Geo-3DGS: 45 000 splatów (teren + glina czerwona + podłoże)');
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  // Fizyka lupy z bezwładnością (popchnięcie palcem)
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
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    lensPhysics.current.x = cx;
    lensPhysics.current.y = cy;
    setLensPos({ x: cx, y: cy });
  }, []);

  // Pętla fizyki bezwładności lupy (60 fps)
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
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Inicjalizacja sceny Three.js + shader 3D Gaussian Splatting
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#040914');
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      55,
      container.clientWidth / container.clientHeight,
      0.1,
      500
    );

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);

    const material = new THREE.ShaderMaterial({
      vertexShader: SPLAT_VERTEX_SHADER,
      fragmentShader: SPLAT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending
    });

    const geom = buildProceduralGeoSplats(45000);
    const points = new THREE.Points(geom, material);
    scene.add(points);
    pointsRef.current = points;

    // Prosta orbita kamery (przeciąganie tła obraca scenę 3DGS, kółko/pinch przybliża)
    let theta = 0.6;
    let phi = 1.05;
    let radius = 34;
    let orbiting = false;
    let prevX = 0;
    let prevY = 0;

    const onDown = (e: PointerEvent) => {
      orbiting = true;
      prevX = e.clientX;
      prevY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!orbiting) return;
      theta -= (e.clientX - prevX) * 0.007;
      phi = Math.max(0.2, Math.min(Math.PI - 0.2, phi - (e.clientY - prevY) * 0.007));
      prevX = e.clientX;
      prevY = e.clientY;
    };
    const onUp = () => {
      orbiting = false;
    };
    const onWheel = (e: WheelEvent) => {
      radius = Math.max(6, Math.min(90, radius + e.deltaY * 0.03));
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: true });

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / container.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);

    let raf = 0;
    const animate = () => {
      if (!orbiting) theta += 0.0012;
      camera.position.set(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.cos(phi),
        radius * Math.sin(phi) * Math.sin(theta)
      );
      camera.lookAt(0, -1.5, 0);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(animate);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(raf);
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
      if (dom.parentNode) dom.parentNode.removeChild(dom);
    };
  }, []);

  const handleSplatUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !pointsRef.current) return;
    const buffer = await file.arrayBuffer();
    const newGeom = parseStandardSplatBuffer(buffer);
    pointsRef.current.geometry.dispose();
    pointsRef.current.geometry = newGeom;
    const count = newGeom.getAttribute('position').count;
    setSplatInfo(`Wczytano plik 3DGS: ${file.name} (${count.toLocaleString()} splatów)`);
  };

  // Obsługa przeciągania i popchnięcia (flick) lupy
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
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#040914' }}>
      <div ref={mountRef} style={{ width: '100%', height: '100%', touchAction: 'none' }} />

      {/* Panel Kierunku 2 (3DGS) */}
      <div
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
          maxWidth: '90vw'
        }}
      >
        <strong>Kierunek 2 · Geo-3DGS</strong>
        <span style={{ color: '#a7f3d0' }}>{splatInfo}</span>
        <label
          style={{
            padding: '4px 10px',
            borderRadius: 999,
            background: '#10b981',
            color: '#022c22',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          Wczytaj .splat
          <input type="file" accept=".splat" onChange={handleSplatUpload} style={{ display: 'none' }} />
        </label>
      </div>

      {/* Ciemnozielona lupa butelkowa v4.5 z fizyką popchnięcia (flick) */}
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
          boxShadow: '0 12px 24px rgba(0, 0, 0, 0.45), 0 0 14px 3px rgba(123, 173, 91, 0.35)'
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
            <div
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
                  <span className="animate-pulse" style={{ color: '#fff', fontWeight: 700 }}>|</span> Popchnij lupę...
                </div>
              )}
              <input
                aria-label="Zapytaj SprytoLupę"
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
            </div>
            <div style={{ fontSize: 8.5, color: '#a7f3d0', textShadow: '0 1px 2px #000' }}>
              Obracaj tło · Popchnij lupę
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
