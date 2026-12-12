'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import * as maplibregl from 'maplibre-gl';
import { dzialkiXray, naturaRelief } from '@/lib/sprytolupa/plugins/corePlugins';
import { sunPosition } from '@/lib/sprytolupa/sun-position';
import { configureMapWorker } from '@/lib/sprytolupa/map-worker';

type Position = { lat: number; lng: number };
type Layer = 'none' | 'parcels' | 'nature';
type Step = 'forward' | 'back' | 'left' | 'right';

const materials = {
  wood: { label: 'Drewno', color: '#b98a5b' },
  white: { label: 'Jasny tynk', color: '#ede9df' },
  dark: { label: 'Ciemna elewacja', color: '#4b4d48' },
};
type Material = keyof typeof materials;

function Interior({ color, sun, registerStep }: {
  color: string;
  sun: ReturnType<typeof sunPosition>;
  registerStep: (move: ((direction: Step) => void) | null) => void;
}) {
  const { camera } = useThree();
  const [target, setTarget] = useState<[number, number, number]>([0, 1.5, -2]);

  useEffect(() => {
    const move = (direction: Step) => {
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() < 0.001) return;
      forward.normalize();
      const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
      const offset = (direction === 'forward' ? forward : direction === 'back' ? forward.negate()
        : direction === 'right' ? right : right.negate()).multiplyScalar(0.6);
      camera.position.add(offset);
      setTarget((previous) => [previous[0] + offset.x, previous[1], previous[2] + offset.z]);
    };
    registerStep(move);
    return () => registerStep(null);
  }, [camera, registerStep]);

  return (
    <>
      <color attach="background" args={['#b8d5df']} />
      <ambientLight intensity={sun.up > 0 ? 0.9 : 0.3} />
      <directionalLight position={[sun.east * 20, Math.max(sun.up, 0.05) * 20, -sun.north * 20]} intensity={sun.up > 0 ? 2 : 0} />
      <pointLight position={[0, 2.8, 0]} intensity={sun.up > 0 ? 3 : 25} color="#ffe1aa" />
      <mesh position={[0, -0.1, 0]}><boxGeometry args={[10, 0.2, 8]} /><meshStandardMaterial color="#b6926c" /></mesh>
      <mesh position={[0, 3.1, 0]}><boxGeometry args={[10, 0.2, 8]} /><meshStandardMaterial color="#e5e2d9" /></mesh>
      <mesh position={[-5, 1.5, 0]}><boxGeometry args={[0.2, 3, 8]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[5, 1.5, 0]}><boxGeometry args={[0.2, 3, 8]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[0, 1.5, -4]}><boxGeometry args={[10, 3, 0.2]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[-3.4, 1.5, 4]}><boxGeometry args={[3.2, 3, 0.2]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[3.4, 1.5, 4]}><boxGeometry args={[3.2, 3, 0.2]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[0, 2.8, 4]}><boxGeometry args={[3.6, 0.4, 0.2]} /><meshStandardMaterial color={color} /></mesh>
      <mesh position={[-2.2, 0.5, -2.5]}><boxGeometry args={[2.8, 1, 1.2]} /><meshStandardMaterial color="#6d8584" /></mesh>
      <mesh position={[2, 0.45, -1.5]}><boxGeometry args={[1.8, 0.9, 0.9]} /><meshStandardMaterial color="#ddd4c3" /></mesh>
      <mesh position={[0, 0.35, -1]}><boxGeometry args={[1.2, 0.7, 0.7]} /><meshStandardMaterial color="#7a5438" /></mesh>
      <OrbitControls makeDefault target={target} enablePan enableZoom minDistance={0.1} maxDistance={20} />
    </>
  );
}

export function SprytolupaWalkthrough({ point, onClose }: { point: Position; onClose: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stepRef = useRef<((direction: Step) => void) | null>(null);
  const [mounted, setMounted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer>('none');
  const [view, setView] = useState<'map' | 'interior'>('map');
  const [material, setMaterial] = useState<Material>('wood');
  const [date, setDate] = useState('2026-06-21');
  const [hour, setHour] = useState(12);
  const sun = sunPosition(new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`), point.lat, point.lng);
  const registerStep = React.useCallback((move: ((direction: Step) => void) | null) => { stepRef.current = move; }, []);

  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    if (!containerRef.current) return;
    let map: maplibregl.Map;
    try {
      configureMapWorker();
      map = new maplibregl.Map({
        container: containerRef.current,
        center: [point.lng, point.lat],
        zoom: 18,
        pitch: 60,
        bearing: -20,
        maxPitch: 75,
        style: {
          version: 8,
          sources: {
            imagery: {
              type: 'raster',
              tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
              tileSize: 256,
              attribution: 'Esri World Imagery',
            },
            terrain: {
              type: 'raster-dem',
              tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
              encoding: 'terrarium',
              tileSize: 256,
              maxzoom: 15,
              attribution: 'AWS Terrain Tiles',
            },
          },
          layers: [{ id: 'imagery', type: 'raster', source: 'imagery' }],
          terrain: { source: 'terrain', exaggeration: 1 },
        },
      });
    } catch (cause) {
      console.error('Nie udało się uruchomić mapy 3D:', cause);
      setError('Nie udało się uruchomić mapy 3D. Sprawdź obsługę WebGL w przeglądarce.');
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.on('error', (event) => {
      console.error('Błąd danych mapy 3D:', event.error);
      setError('Nie udało się pobrać części danych mapy. Sprawdź połączenie lub dostępność źródła.');
    });
    map.on('style.load', () => {
      const latOffset = 4 / 111320;
      const lngOffset = 5 / (111320 * Math.cos(point.lat * Math.PI / 180));
      const { lat, lng } = point;
      map.addSource('demo-house', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [[
            [lng - lngOffset, lat - latOffset], [lng + lngOffset, lat - latOffset],
            [lng + lngOffset, lat + latOffset], [lng - lngOffset, lat + latOffset],
            [lng - lngOffset, lat - latOffset],
          ]] },
        },
      });
      map.addLayer({
        id: 'demo-house', type: 'fill-extrusion', source: 'demo-house',
        paint: { 'fill-extrusion-color': materials.wood.color, 'fill-extrusion-height': 3.2, 'fill-extrusion-opacity': 1 },
      });
      setLoaded(true);
    });
    return () => {
      mapRef.current = null;
      map.remove();
    };
  }, [mounted, point.lat, point.lng]);

  useEffect(() => {
    const map = mapRef.current;
    if (loaded && map?.getLayer('demo-house')) map.setPaintProperty('demo-house', 'fill-extrusion-color', materials[material].color);
  }, [loaded, material]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded || layer === 'none') return;
    const plugin = layer === 'parcels' ? dzialkiXray : naturaRelief;
    try {
      plugin.mount(map);
      if (map.getLayer('demo-house')) map.moveLayer('demo-house');
    } catch (cause) {
      console.error('Nie udało się włączyć warstwy:', cause);
      setError('Nie udało się włączyć wybranej warstwy.');
    }
    return () => { if (mapRef.current === map) plugin.unmount(map); };
  }, [loaded, layer]);

  if (!mounted) return null;

  return createPortal(
    <div data-sprytolupa-walkthrough role="dialog" aria-modal="true" aria-label="Spacer 3D — prototyp"
      style={{ position: 'fixed', inset: 0, zIndex: 3000, background: '#0c1c19', color: '#fff', display: 'flex', flexDirection: 'column', fontFamily: 'system-ui, sans-serif', pointerEvents: 'auto', touchAction: 'auto' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: '8px 12px' }}>
        <strong>Sprytolupa · Spacer 3D — prototyp</strong>
        <span style={{ fontSize: 12 }}>{point.lat.toFixed(5)}, {point.lng.toFixed(5)}</span>
        <button type="button" onClick={onClose} style={{ marginLeft: 'auto' }}>Zamknij</button>
      </header>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '0 12px 8px', alignItems: 'center', fontSize: 13, maxHeight: '35vh', overflowY: 'auto' }}>
        <button type="button" aria-pressed={view === 'map'} onClick={() => { setView('map'); requestAnimationFrame(() => mapRef.current?.resize()); }}>Teren 3D</button>
        <button type="button" aria-pressed={view === 'interior'} onClick={() => setView('interior')}>Wnętrze domu</button>
        <label>Materiał <select value={material} onChange={(event) => setMaterial(event.target.value as Material)}>
          {Object.entries(materials).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </select></label>
        <label>Warstwa <select value={layer} onChange={(event) => setLayer(event.target.value as Layer)}>
          <option value="none">Bez nakładki</option><option value="parcels">Działki i sieci (GUGiK)</option><option value="nature">Relief i geologia</option>
        </select></label>
        <label>Data UTC <input type="date" value={date} onChange={(event) => { if (event.target.value) setDate(event.target.value); }} /></label>
        <label>Godzina UTC {String(hour).padStart(2, '0')}:00 <input type="range" min="0" max="23" value={hour} onChange={(event) => setHour(Number(event.target.value))} /></label>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <div ref={containerRef} style={{ position: 'absolute', inset: 0, visibility: view === 'map' ? 'visible' : 'hidden' }} />
        {view === 'interior' && <Canvas camera={{ position: [0, 1.7, 2], fov: 65 }} fallback={<p>Przeglądarka nie obsługuje WebGL.</p>}>
          <Interior color={materials[material].color} sun={sun} registerStep={registerStep} />
        </Canvas>}
        {view === 'interior' && <div style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', display: 'flex', gap: 6 }}>
          {([['left', '←'], ['forward', '↑'], ['back', '↓'], ['right', '→']] as const).map(([direction, label]) =>
            <button type="button" key={direction} aria-label={{ left: 'W lewo', forward: 'Do przodu', back: 'Do tyłu', right: 'W prawo' }[direction]} onClick={() => stepRef.current?.(direction)} style={{ padding: '8px 14px' }}>{label}</button>)}
        </div>}
      </div>
      <footer style={{ padding: '7px 12px', fontSize: 11, lineHeight: 1.4 }}>
        {error && <div role="alert" style={{ color: '#fca5a5' }}>{error}</div>}
        Dom jest modelem pokazowym 10 × 8 m, nie projektem ani granicą działki. Teren: AWS Terrain Tiles; obraz: Esri (data nieustalona).
        Nakładki: GUGiK lub Macrostrat (dostępność zależy od miejsca). Słońce jest przybliżone i wpływa tylko na wnętrze, nie na cienie mapy. Przeciągnij, aby się rozejrzeć.
      </footer>
    </div>,
    document.body,
  );
}
