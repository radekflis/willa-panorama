'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { queryQuantumSmoke, type SmokeResponse, type SmokeFeature } from '@/lib/sprytolupa/smokeClient';

const PL_TO_EN: Record<string, string> = {
  'miedź': 'copper',
  'miedz': 'copper',
  'żelazo': 'iron',
  'zelazo': 'iron',
  'złoto': 'gold',
  'zloto': 'gold',
  'lit': 'lithium',
  'kopalnie': 'mining',
  'kopalnia': 'mining',
  'złoża': 'minerals',
  'zloza': 'minerals',
  'minerały': 'minerals',
  'mineraly': 'minerals',
  'geologia': 'geology',
  'skały': 'geology',
  'skaly': 'geology',
  'woda': 'water',
  'klimat': 'climate',
  'pogoda': 'climate',
  'las': 'forest',
  'lasy': 'forest',
  'energia': 'energy',
  'słońce': 'solar',
  'slonce': 'solar',
  'wiatr': 'wind',
  'działki': 'parcel',
  'dzialki': 'parcel',
  'kataster': 'cadastre',
  'prawo': 'zoning',
  'koncesje': 'mining',
  'skażenia': 'pollution',
  'skazenia': 'pollution',
  'powódź': 'flood',
  'powodz': 'flood',
  'wulkan': 'volcano',
  'przyroda': 'biodiversity'
};

function expandQueryForOcean(raw: string): string {
  const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
  const extra: string[] = [];
  for (const t of tokens) {
    if (PL_TO_EN[t]) extra.push(PL_TO_EN[t]);
  }
  return extra.length > 0 ? `${raw} ${extra.join(' ')}` : raw;
}

interface GeoTarget {
  lon: number;
  lat: number;
  bbox: [number, number, number, number];
  label: string;
}

async function geocodePlace(rawQuery: string): Promise<GeoTarget | null> {
  const words = rawQuery.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  const candidates = [
    words[0],
    words.slice(0, 2).join(' '),
    rawQuery.trim()
  ].filter((v, i, arr) => v.length >= 2 && arr.indexOf(v) === i);

  for (const q of candidates) {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!res.ok) continue;
      const items = await res.json();
      const hit = items?.[0];
      if (!hit) continue;

      const lat = Number(hit.lat);
      const lon = Number(hit.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const span = 1.6;
      return {
        lon,
        lat,
        bbox: [lon - span, lat - span, lon + span, lat + span],
        label: String(hit.display_name || q).split(',')[0]
      };
    } catch {
      continue;
    }
  }
  return null;
}

export default function SprytoLupa3DMap() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [smoke, setSmoke] = useState<SmokeResponse | null>(null);
  const [selected, setSelected] = useState<SmokeFeature | null>(null);
  const [pitch3D, setPitch3D] = useState(true);

  // Pozycja lupy w pikselach (domyślnie środek ekranu, przesuwa się dokładnie pod palec)
  const [lensPos, setLensPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setLensPos({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  }, []);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      center: [16.8, 51.05],
      zoom: 8.5,
      pitch: 56,
      bearing: -12,
      style: {
        version: 8,
        sources: {
          satellite: {
            type: 'raster',
            tiles: [
              'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
            ],
            tileSize: 256,
            attribution: 'Esri World Imagery'
          },
          terrainDem: {
            type: 'raster-dem',
            tiles: [
              'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
            ],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 15
          }
        },
        layers: [
          {
            id: 'satellite-layer',
            type: 'raster',
            source: 'satellite'
          }
        ],
        terrain: {
          source: 'terrainDem',
          exaggeration: 1.35
        }
      }
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    // Stuknięcie w mapę przesuwa lupę dokładnie centralnie pod palec
    map.on('click', (e: maplibregl.MapMouseEvent) => {
      const features = map.queryRenderedFeatures(e.point, { layers: ['quantum-points-core'] });
      if (features.length > 0) return;
      setLensPos({ x: e.point.x, y: e.point.y });
    });

    map.on('style.load', () => {
      try {
        map.setProjection({ type: 'globe' });
      } catch {}

      map.addSource('quantum-foil', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      // Kolorowa folia rozpięta BEZPOŚREDNIO na rzeźbie terenu 3D (zawsze widoczna)
      map.addLayer({
        id: 'quantum-foil-surface',
        type: 'fill',
        source: 'quantum-foil',
        paint: {
          'fill-color': [
            'interpolate',
            ['linear'],
            ['get', 'pressure'],
            0, '#10b981',
            0.5, '#06b6d4',
            1, '#e11d48'
          ],
          'fill-opacity': 0.36
        }
      });

      map.addLayer({
        id: 'quantum-foil-outline',
        type: 'line',
        source: 'quantum-foil',
        paint: {
          'line-color': '#6ee7b7',
          'line-width': 3,
          'line-opacity': 0.95
        }
      });

      map.addSource('quantum-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'quantum-points-glow',
        type: 'circle',
        source: 'quantum-points',
        paint: {
          'circle-radius': 18,
          'circle-color': '#e11d48',
          'circle-opacity': 0.42,
          'circle-blur': 0.55
        }
      });

      map.addLayer({
        id: 'quantum-points-core',
        type: 'circle',
        source: 'quantum-points',
        paint: {
          'circle-radius': 7.5,
          'circle-color': '#fecdd3',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#9f1239'
        }
      });

      map.on('click', 'quantum-points-core', (e: maplibregl.MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== 'Point') return;
        const props = f.properties as Record<string, unknown>;
        let parsedAttrs: Record<string, unknown> = {};
        if (typeof props.attributes === 'string') {
          try {
            parsedAttrs = JSON.parse(props.attributes);
          } catch {}
        }
        setSelected({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: f.geometry.coordinates as [number, number]
          },
          properties: {
            source_id: String(props.source_id || ''),
            source_title: String(props.source_title || ''),
            protocol: String(props.protocol || ''),
            title: String(props.title || 'Punkt'),
            assertive_weight: Number(props.assertive_weight || 0),
            audio_url: props.audio_url ? String(props.audio_url) : null,
            image: props.image ? String(props.image) : null,
            attributes: parsedAttrs
          }
        });
      });

      map.on('mouseenter', 'quantum-points-core', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'quantum-points-core', () => {
        map.getCanvas().style.cursor = '';
      });
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const runScan = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const map = mapRef.current;
    if (!map || !query.trim()) return;

    setBusy(true);
    setSelected(null);
    setErrorText(null);
    setStatusText('Namierzam cel...');

    try {
      const geo = await geocodePlace(query);
      let bbox: [number, number, number, number];

      if (geo) {
        setStatusText(`Wormhole → ${geo.label}`);
        map.flyTo({
          center: [geo.lon, geo.lat],
          zoom: 6.8,
          pitch: pitch3D ? 55 : 0,
          duration: 1800,
          essential: true
        });
        setLensPos({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
        bbox = geo.bbox;
      } else {
        const b = map.getBounds();
        bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      }

      setStatusText('Dym Kwantowy...');
      const expandedQuery = expandQueryForOcean(query);
      const res = await queryQuantumSmoke(bbox, expandedQuery);
      setSmoke(res);
      setStatusText(null);

      // Kolorowa folia rozpięta na terenie w centrum obszaru
      const dx = (bbox[2] - bbox[0]) * 0.32;
      const dy = (bbox[3] - bbox[1]) * 0.32;
      const cx = (bbox[0] + bbox[2]) / 2;
      const cy = (bbox[1] + bbox[3]) / 2;

      const foilGeoJson: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              pressure: Math.min(1, Math.max(0.25, res.live_super_sum / 1.2))
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[
                [cx - dx, cy - dy],
                [cx + dx, cy - dy],
                [cx + dx, cy + dy],
                [cx - dx, cy + dy],
                [cx - dx, cy - dy]
              ]]
            }
          }
        ]
      };

      const foilSource = map.getSource('quantum-foil') as maplibregl.GeoJSONSource | undefined;
      foilSource?.setData(foilGeoJson);

      const ptsSource = map.getSource('quantum-points') as maplibregl.GeoJSONSource | undefined;
      ptsSource?.setData(res.data as unknown as GeoJSON.FeatureCollection);
    } catch (err) {
      setStatusText(null);
      setErrorText(err instanceof Error ? err.message : 'Błąd połączenia z /api/sprytolupa/smoke');
    } finally {
      setBusy(false);
    }
  };

  const focusKeyword = (kw: string) => {
    const map = mapRef.current;
    if (!map || !smoke) return;
    const feat = smoke.data.features.find((f) =>
      `${f.properties.title} ${f.properties.source_title}`.toLowerCase().includes(kw.toLowerCase())
    );
    if (!feat) return;
    const [lon, lat] = feat.geometry.coordinates;
    map.flyTo({ center: [lon, lat], zoom: 8.5, pitch: pitch3D ? 55 : 0, duration: 1200 });
    setSelected(feat);
  };

  const toggle3D = () => {
    const map = mapRef.current;
    if (!map) return;
    const next = !pitch3D;
    setPitch3D(next);
    map.easeTo({ pitch: next ? 56 : 0, duration: 700 });
  };

  const attrEntries = selected
    ? Object.entries(selected.properties.attributes || {})
        .filter(([, v]) => v != null && String(v).trim() !== '')
        .slice(0, 6)
    : [];

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#020617' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Ciemnozielona lupa butelkowa v4.5 — płynnie podąża za miejscem dotknięcia */}
      {lensPos && (
        <div
          style={{
            position: 'fixed',
            left: lensPos.x,
            top: lensPos.y,
            transform: 'translate(-50%, -50%)',
            width: 168,
            height: 168,
            borderRadius: '50%',
            zIndex: 20,
            pointerEvents: 'none',
            boxShadow: smoke && smoke.resolved_points_count > 0
              ? '0 12px 24px rgba(0, 0, 0, 0.35), 0 0 12px 3px rgba(123, 173, 91, 0.38), 0 0 20px 4px rgba(208, 170, 83, 0.22)'
              : '0 12px 24px rgba(0, 0, 0, 0.35)',
            transition: 'left 320ms cubic-bezier(0.22, 1, 0.36, 1), top 320ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 350ms ease'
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
                onSubmit={runScan}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                style={{ position: 'relative', width: '100%', pointerEvents: 'auto', touchAction: 'manipulation' }}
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
                  aria-label="Zapytaj SprytoLupę"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  maxLength={200}
                  style={{
                    boxSizing: 'border-box',
                    width: '100%',
                    minWidth: 0,
                    height: 20,
                    padding: 0,
                    border: 0,
                    outline: 0,
                    background: 'transparent',
                    color: '#fff',
                    textShadow: '0 1px 3px #000',
                    fontSize: 16,
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                    pointerEvents: 'auto'
                  }}
                />
              </form>

              {smoke && smoke.rubyKeywords.length > 0 && !busy && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2, pointerEvents: 'auto' }}>
                  {smoke.rubyKeywords.slice(0, 6).map((kw) => (
                    <button
                      key={kw}
                      type="button"
                      title={kw}
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={() => focusKeyword(kw)}
                      style={{
                        minWidth: 0,
                        height: 14,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        border: '1px solid rgba(255, 110, 125, 0.45)',
                        borderRadius: 3,
                        padding: '0 3px',
                        background: 'rgba(155, 17, 30, 0.72)',
                        backdropFilter: 'blur(4px)',
                        WebkitBackdropFilter: 'blur(4px)',
                        color: '#fff',
                        textShadow: '0 1px 2px #3d0007',
                        fontSize: 9,
                        lineHeight: '12px',
                        cursor: 'pointer',
                        touchAction: 'manipulation'
                      }}
                    >
                      {kw}
                    </button>
                  ))}
                </div>
              )}

              {(busy || statusText) && (
                <div style={{ color: '#a7f3d0', fontSize: 9, lineHeight: 1.1, textShadow: '0 1px 3px #000' }}>
                  {statusText || 'Szukam...'}
                </div>
              )}

              {smoke && !busy && (
                <div style={{ color: 'rgba(255,255,255,0.88)', fontSize: 8.5, lineHeight: 1.1, textShadow: '0 1px 2px #000', whiteSpace: 'nowrap' }}>
                  Σ! {smoke.live_super_sum} · {smoke.resolved_points_count} pkt · {smoke.responding_sources_count} źr.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Przycisk 3D / 2D */}
      <button
        type="button"
        onClick={toggle3D}
        style={{
          position: 'fixed',
          top: 16,
          left: 16,
          zIndex: 25,
          border: '1px solid rgba(110, 231, 183, 0.5)',
          borderRadius: 999,
          padding: '6px 12px',
          background: 'rgba(6, 46, 36, 0.82)',
          color: '#ecfdf5',
          fontSize: 12,
          fontWeight: 700,
          cursor: 'pointer'
        }}
      >
        {pitch3D ? '3D ON' : '2D'}
      </button>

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
            border: '1px solid rgba(252, 165, 165, 0.6)',
            color: '#fff',
            fontSize: 12,
            maxWidth: '90vw',
            textAlign: 'center',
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
            width: 'min(90vw, 350px)',
            padding: 12,
            borderRadius: 14,
            background: 'rgba(15, 23, 42, 0.92)',
            border: '1px solid rgba(251, 113, 133, 0.6)',
            color: '#fff',
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ color: '#fecdd3', fontSize: 13 }}>{selected.properties.title}</strong>
            <button
              type="button"
              onClick={() => setSelected(null)}
              style={{ border: 0, background: 'transparent', color: '#fff', cursor: 'pointer', fontSize: 14 }}
            >
              ✕
            </button>
          </div>
          <div style={{ fontSize: 11, color: '#6ee7b7', marginTop: 2 }}>{selected.properties.source_title}</div>
          {attrEntries.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'rgba(255,255,255,0.88)' }}>
              {attrEntries.map(([k, v]) => (
                <div key={k}>
                  <span style={{ color: '#94a3b8' }}>{k}: </span>
                  <span>{String(v).slice(0, 120)}</span>
                </div>
              ))}
            </div>
          )}
          {selected.properties.audio_url && (
            <audio controls src={selected.properties.audio_url} style={{ width: '100%', height: 28, marginTop: 8 }} />
          )}
        </div>
      )}
    </div>
  );
}
