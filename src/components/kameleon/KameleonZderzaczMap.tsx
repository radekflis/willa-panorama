'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

interface DepositHit {
  id: string;
  name: string;
  mineral: string;
  status: string;
  source: string;
  lon: number;
  lat: number;
  attributes: Record<string, unknown>;
}

interface ZderzaczResponse {
  query: string;
  isGeoIntent: boolean;
  kameleonMode: string;
  target: { lon: number; lat: number; zoom: number; label: string; inPoland: boolean } | null;
  deposits: DepositHit[];
  rubyKeywords: string[];
  error?: string;
}

export default function KameleonZderzaczMap() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kameleonLabel, setKameleonLabel] = useState('Geoportal HD (Polska)');
  const [midasVisible, setMidasVisible] = useState(false);
  const [result, setResult] = useState<ZderzaczResponse | null>(null);
  const [selected, setSelected] = useState<DepositHit | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Ciemnozielona lupa v4.5 z fizyką popchnięcia (flick)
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

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      center: [16.62, 50.96], // Borzygniew / Jezioro Mietkowskie
      zoom: 13,
      pitch: 42,
      bearing: -10,
      maxZoom: 20,
      style: {
        version: 8,
        sources: {
          // 1. Globalny satelita z maxzoom: 17 -> zero "kartki papieru"!
          esriGlobal: {
            type: 'raster',
            tiles: [
              'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
            ],
            tileSize: 256,
            maxzoom: 17
          },
          // 2. Kameleon PL: aktualna Ortofotomapa HD z Geoportalu
          geoportalHD: {
            type: 'raster',
            tiles: [
              'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=Raster&STYLES=&FORMAT=image/jpeg&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}'
            ],
            tileSize: 256,
            bounds: [14.0, 49.0, 24.2, 55.0],
            maxzoom: 20
          },
          // 3. Kameleon Geologia PL: żywa warstwa złóż kopalin PIG-PIB MIDAS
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
            paint: { 'raster-opacity': 0.72 }
          }
        ]
      }
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    map.on('style.load', () => {
      map.addSource('zderzacz-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'zderzacz-glow',
        type: 'circle',
        source: 'zderzacz-points',
        paint: {
          'circle-radius': 18,
          'circle-color': '#e11d48',
          'circle-opacity': 0.35,
          'circle-blur': 0.55
        }
      });

      map.addLayer({
        id: 'zderzacz-core',
        type: 'circle',
        source: 'zderzacz-points',
        paint: {
          'circle-radius': 7,
          'circle-color': '#fecdd3',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#9f1239'
        }
      });

      map.on('click', 'zderzacz-core', (e: maplibregl.MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== 'Point') return;
        const p = f.properties as Record<string, unknown>;
        let attrs: Record<string, unknown> = {};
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
          attributes: attrs
        });
      });

      map.on('mouseenter', 'zderzacz-core', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'zderzacz-core', () => { map.getCanvas().style.cursor = ''; });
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
    setErrorText(null);

    try {
      const res = await fetch('/api/sprytolupa/zderzacz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      const data = (await res.json()) as ZderzaczResponse;
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Błąd Zderzacza');
      }

      setResult(data);
      setKameleonLabel(data.kameleonMode);

      if (data.target) {
        map.flyTo({
          center: [data.target.lon, data.target.lat],
          zoom: data.target.zoom,
          pitch: 42,
          duration: 1600,
          essential: true
        });
      }

      // Automatyczne włączenie warstwy złóż PIG-PIB MIDAS w Polsce
      const showMidas = Boolean(data.target?.inPoland && data.isGeoIntent);
      toggleMidas(showMidas);

      const fc: GeoJSON.FeatureCollection = {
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
      };

      const src = map.getSource('zderzacz-points') as maplibregl.GeoJSONSource | undefined;
      src?.setData(fc);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Błąd połączenia');
    } finally {
      setBusy(false);
    }
  };

  const focusDeposit = (kw: string) => {
    const map = mapRef.current;
    if (!map || !result) return;
    const hit = result.deposits.find((d) =>
      `${d.name} ${d.mineral}`.toLowerCase().includes(kw.toLowerCase())
    );
    if (!hit) return;
    map.flyTo({ center: [hit.lon, hit.lat], zoom: 14, pitch: 45, duration: 1100 });
    setSelected(hit);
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
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
  };

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#020617' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Panel Auto-Kameleona */}
      <div
        style={{
          position: 'fixed',
          top: 16,
          left: 16,
          zIndex: 25,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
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
        <strong>Kameleon:</strong>
        <span style={{ color: '#a7f3d0' }}>{kameleonLabel}</span>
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
          {midasVisible ? 'Złoża MIDAS: ON' : 'Złoża MIDAS: OFF'}
        </button>
      </div>

      {/* Ciemnozielona lupa butelkowa v4.5 z fizyką popchnięcia */}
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
          boxShadow: result && result.deposits.length > 0
            ? '0 12px 24px rgba(0, 0, 0, 0.4), 0 0 14px 3px rgba(123, 173, 91, 0.42)'
            : '0 12px 24px rgba(0, 0, 0, 0.4)'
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
                      background: 'rgba(155, 17, 30, 0.78)',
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
                Zderzacz analizuje...
              </div>
            )}

            {result && !busy && (
              <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: 8.5, textShadow: '0 1px 2px #000' }}>
                {result.deposits.length} złóż PIG-PIB MIDAS
              </div>
            )}
          </div>
        </div>
      </div>

      {errorText && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            padding: '8px 14px',
            borderRadius: 12,
            background: 'rgba(127, 29, 29, 0.9)',
            color: '#fff',
            fontSize: 12,
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          {errorText}
        </div>
      )}

      {selected && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 16,
            zIndex: 30,
            width: 'min(90vw, 360px)',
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
          <div style={{ marginTop: 8, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div><span style={{ color: '#94a3b8' }}>Kopalina: </span>{selected.mineral}</div>
            <div><span style={{ color: '#94a3b8' }}>Stan: </span>{selected.status}</div>
          </div>
        </div>
      )}
    </div>
  );
}
