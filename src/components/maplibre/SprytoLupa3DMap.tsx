'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { queryQuantumSmoke, type SmokeResponse, type SmokeFeature } from '@/lib/sprytolupa/smokeClient';

export default function SprytoLupa3DMap() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [query, setQuery] = useState('geology');
  const [busy, setBusy] = useState(false);
  const [smoke, setSmoke] = useState<SmokeResponse | null>(null);
  const [selected, setSelected] = useState<SmokeFeature | null>(null);
  const [pitch3D, setPitch3D] = useState(true);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      center: [16.8, 51.05],
      zoom: 9.5,
      pitch: 55,
      bearing: -15,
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

    map.on('style.load', () => {
      try {
        map.setProjection({ type: 'globe' });
      } catch {
        // fallback do mercatora w starszych WebGL
      }

      map.addSource('quantum-foil', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });

      map.addLayer({
        id: 'quantum-foil-3d',
        type: 'fill-extrusion',
        source: 'quantum-foil',
        paint: {
          'fill-extrusion-color': [
            'interpolate',
            ['linear'],
            ['get', 'pressure'],
            0, '#10b981',
            0.5, '#06b6d4',
            1, '#e11d48'
          ],
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.34
        }
      });

      map.addLayer({
        id: 'quantum-foil-outline',
        type: 'line',
        source: 'quantum-foil',
        paint: {
          'line-color': '#6ee7b7',
          'line-width': 2.2,
          'line-opacity': 0.9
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
          'circle-radius': 13,
          'circle-color': '#e11d48',
          'circle-opacity': 0.3,
          'circle-blur': 0.6
        }
      });

      map.addLayer({
        id: 'quantum-points-core',
        type: 'circle',
        source: 'quantum-points',
        paint: {
          'circle-radius': 6,
          'circle-color': '#fecdd3',
          'circle-stroke-width': 2,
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
    if (!map) return;

    setBusy(true);
    setSelected(null);
    try {
      const b = map.getBounds();
      const bbox: [number, number, number, number] = [
        b.getWest(),
        b.getSouth(),
        b.getEast(),
        b.getNorth()
      ];

      const res = await queryQuantumSmoke(bbox, query);
      setSmoke(res);

      // Kolorowa folia 3D rozpięta nad centralnym obszarem badania
      const dx = (bbox[2] - bbox[0]) * 0.28;
      const dy = (bbox[3] - bbox[1]) * 0.28;
      const cx = (bbox[0] + bbox[2]) / 2;
      const cy = (bbox[1] + bbox[3]) / 2;

      const foilGeoJson: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              pressure: Math.min(1, res.live_super_sum / 1.2),
              height: Math.max(120, Math.min(2400, Math.round(res.live_super_sum * 900)))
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
    } finally {
      setBusy(false);
    }
  };

  const toggle3D = () => {
    const map = mapRef.current;
    if (!map) return;
    const next = !pitch3D;
    setPitch3D(next);
    map.easeTo({ pitch: next ? 58 : 0, duration: 700 });
  };

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#020617' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      <form
        onSubmit={runScan}
        style={{
          position: 'fixed',
          top: 16,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 20,
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          padding: '8px 12px',
          borderRadius: 999,
          background: 'rgba(6, 46, 36, 0.85)',
          border: '1px solid rgba(52, 211, 153, 0.5)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          boxShadow: '0 8px 28px rgba(0,0,0,0.45)',
          maxWidth: '94vw'
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Intencja (np. geology, copper, water)..."
          style={{
            background: 'transparent',
            border: 0,
            outline: 0,
            color: '#fff',
            fontSize: 15,
            width: 220
          }}
        />
        <button
          type="submit"
          disabled={busy}
          style={{
            border: 0,
            borderRadius: 999,
            padding: '6px 14px',
            background: '#10b981',
            color: '#022c22',
            fontWeight: 700,
            fontSize: 13,
            cursor: 'pointer'
          }}
        >
          {busy ? 'Skanuję...' : 'Kolaps 3D'}
        </button>
        <button
          type="button"
          onClick={toggle3D}
          style={{
            border: '1px solid rgba(255,255,255,0.25)',
            borderRadius: 999,
            padding: '6px 10px',
            background: 'rgba(255,255,255,0.1)',
            color: '#fff',
            fontSize: 12,
            cursor: 'pointer'
          }}
        >
          {pitch3D ? '3D ON' : '2D'}
        </button>
      </form>

      {smoke && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            left: 16,
            zIndex: 20,
            padding: '8px 12px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.84)',
            border: '1px solid rgba(52, 211, 153, 0.45)',
            color: '#ecfdf5',
            fontSize: 12,
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          <strong>Σ! {smoke.live_super_sum}</strong> · {smoke.resolved_points_count} pkt · {smoke.responding_sources_count} źr.
        </div>
      )}

      {selected && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 16,
            zIndex: 25,
            width: 'min(90vw, 340px)',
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
          {selected.properties.audio_url && (
            <audio controls src={selected.properties.audio_url} style={{ width: '100%', height: 28, marginTop: 8 }} />
          )}
        </div>
      )}
    </div>
  );
}
