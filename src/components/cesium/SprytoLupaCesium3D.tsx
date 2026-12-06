'use client';

import React, { useEffect, useRef, useState } from 'react';
import { queryQuantumSmoke, type SmokeResponse, type SmokeFeature } from '@/lib/sprytolupa/smokeClient';

declare global {
  interface Window {
    Cesium?: any;
  }
}

const CESIUM_VERSION = '1.124';
const CESIUM_JS = `https://cesium.com/downloads/cesiumjs/releases/${CESIUM_VERSION}/Build/Cesium/Cesium.js`;
const CESIUM_CSS = `https://cesium.com/downloads/cesiumjs/releases/${CESIUM_VERSION}/Build/Cesium/Widgets/widgets.css`;

const PL_TO_EN: Record<string, string> = {
  'glina': 'clay kaolin',
  'gliny': 'clay kaolin',
  'czerwona': 'red',
  'ił': 'clay',
  'il': 'clay',
  'haloizyt': 'halloysite clay',
  'piasek': 'sand',
  'żwir': 'gravel',
  'zwir': 'gravel',
  'bazalt': 'basalt',
  'granit': 'granite',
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
  'las': 'forest',
  'energia': 'energy',
  'działki': 'parcel',
  'dzialki': 'parcel',
  'kataster': 'cadastre',
  'prawo': 'zoning'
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
  altitude: number;
  label: string;
}

async function geocodeSmart(rawQuery: string): Promise<GeoTarget | null> {
  const words = rawQuery.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  const candidates = [words[0], words.slice(0, 2).join(' '), rawQuery.trim()].filter(
    (v, i, arr) => v.length >= 2 && arr.indexOf(v) === i
  );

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

      const bb = Array.isArray(hit.boundingbox) ? hit.boundingbox.map(Number) : null;
      const latSpan = bb && bb.length === 4 ? Math.abs(bb[1] - bb[0]) : 0.08;
      const lonSpan = bb && bb.length === 4 ? Math.abs(bb[3] - bb[2]) : 0.08;
      const maxSpan = Math.max(latSpan, lonSpan, 0.02);

      // Inteligentna wysokość lotu: wieś ~1.8 km, miasto ~8 km, kraj ~900 km
      const altitude = Math.max(1600, Math.min(1400000, maxSpan * 115000));
      const scanSpan = Math.max(0.06, Math.min(2.2, maxSpan * 0.9));

      return {
        lon,
        lat,
        bbox: [lon - scanSpan, lat - scanSpan, lon + scanSpan, lat + scanSpan],
        altitude,
        label: String(hit.display_name || q).split(',')[0]
      };
    } catch {
      continue;
    }
  }
  return null;
}

function loadCesiumAssets(): Promise<any> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') return reject(new Error('No window'));
    if (window.Cesium) return resolve(window.Cesium);

    if (!document.querySelector(`link[href="${CESIUM_CSS}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = CESIUM_CSS;
      document.head.appendChild(link);
    }

    const existing = document.querySelector(`script[src="${CESIUM_JS}"]`) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(window.Cesium));
      existing.addEventListener('error', reject);
      return;
    }

    const script = document.createElement('script');
    script.src = CESIUM_JS;
    script.async = true;
    script.onload = () => resolve(window.Cesium);
    script.onerror = () => reject(new Error('Nie udało się załadować CesiumJS'));
    document.head.appendChild(script);
  });
}

export default function SprytoLupaCesium3D() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<any>(null);
  const entitiesRef = useRef<any[]>([]);

  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [smoke, setSmoke] = useState<SmokeResponse | null>(null);
  const [selected, setSelected] = useState<SmokeFeature | null>(null);
  const [subsurface, setSubsurface] = useState(0); // 0..100% przezroczystości gruntu

  // Pozycja i przeciąganie ciemnozielonej lupy palcem
  const [lensPos, setLensPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ active: boolean; offsetX: number; offsetY: number }>({
    active: false,
    offsetX: 0,
    offsetY: 0
  });

  useEffect(() => {
    setLensPos({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  }, []);

  useEffect(() => {
    let destroyed = false;

    loadCesiumAssets()
      .then((Cesium) => {
        if (destroyed || !containerRef.current || viewerRef.current) return;

        const viewer = new Cesium.Viewer(containerRef.current, {
          baseLayer: false,
          animation: false,
          timeline: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          baseLayerPicker: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          infoBox: false,
          selectionIndicator: false,
          creditContainer: document.createElement('div')
        });

        // 1. Globalny podkład satelitarny
        viewer.imageryLayers.addImageryProvider(
          new Cesium.UrlTemplateImageryProvider({
            url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            maximumLevel: 18
          })
        );

        // 2. Polska Ortofotomapa HD z Geoportalu (aktualna, ostra, bez "końca mapy")
        viewer.imageryLayers.addImageryProvider(
          new Cesium.WebMapServiceImageryProvider({
            url: 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution',
            layers: 'Raster',
            parameters: { format: 'image/png', transparent: true },
            rectangle: Cesium.Rectangle.fromDegrees(14.0, 49.0, 24.2, 55.0),
            maximumLevel: 21
          })
        );

        // Odblokowanie zaglądania pod ziemię (Subsurface)
        viewer.scene.screenSpaceCameraController.enableCollisionDetection = false;
        viewer.scene.globe.depthTestAgainstTerrain = false;

        // Start nad Dolnym Śląskiem / Borzygniewem
        viewer.camera.setView({
          destination: Cesium.Cartesian3.fromDegrees(16.62, 50.96, 18000),
          orientation: {
            heading: Cesium.Math.toRadians(0),
            pitch: Cesium.Math.toRadians(-48),
            roll: 0
          }
        });

        // Kliknięcie w globus: albo otwiera punkt 3D, albo przywołuje lupę pod palec
        const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        handler.setInputAction((movement: any) => {
          const picked = viewer.scene.pick(movement.position);
          if (picked?.id?.properties?.smokeFeature) {
            const feat = picked.id.properties.smokeFeature.getValue();
            setSelected(feat);
            return;
          }
          setLensPos({ x: movement.position.x, y: movement.position.y });
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

        viewerRef.current = viewer;
        setReady(true);
      })
      .catch((err) => {
        setErrorText(err instanceof Error ? err.message : 'Błąd inicjalizacji CesiumJS');
      });

    return () => {
      destroyed = true;
      if (viewerRef.current) {
        viewerRef.current.destroy();
        viewerRef.current = null;
      }
    };
  }, []);

  // Reakcja suwaka Subsurface (Przekrój pod ziemię)
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const t = viewer.scene.globe.translucency;
    if (subsurface > 0) {
      t.enabled = true;
      t.frontFaceAlpha = Math.max(0.22, 1 - (subsurface / 100) * 0.78);
    } else {
      t.enabled = false;
      t.frontFaceAlpha = 1.0;
    }
  }, [subsurface]);

  const clearEntities = () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    for (const ent of entitiesRef.current) {
      viewer.entities.remove(ent);
    }
    entitiesRef.current = [];
  };

  const runScan = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const viewer = viewerRef.current;
    const Cesium = window.Cesium;
    if (!viewer || !Cesium || !query.trim()) return;

    setBusy(true);
    setSelected(null);
    setErrorText(null);
    setStatusText('Namierzam cel...');

    try {
      const geo = await geocodeSmart(query);
      let bbox: [number, number, number, number];

      if (geo) {
        setStatusText(`Wormhole → ${geo.label}`);
        viewer.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(geo.lon, geo.lat - (geo.altitude / 180000), geo.altitude),
          orientation: {
            heading: Cesium.Math.toRadians(0),
            pitch: Cesium.Math.toRadians(-45),
            roll: 0
          },
          duration: 1.8
        });
        bbox = geo.bbox;
      } else {
        const rect = viewer.camera.computeViewRectangle();
        if (rect) {
          bbox = [
            Cesium.Math.toDegrees(rect.west),
            Cesium.Math.toDegrees(rect.south),
            Cesium.Math.toDegrees(rect.east),
            Cesium.Math.toDegrees(rect.north)
          ];
        } else {
          bbox = [16.4, 50.8, 16.9, 51.1];
        }
      }

      setStatusText('Dym Kwantowy...');
      const res = await queryQuantumSmoke(bbox, expandQueryForOcean(query));
      setSmoke(res);
      setStatusText(null);
      clearEntities();

      const cx = (bbox[0] + bbox[2]) / 2;
      const cy = (bbox[1] + bbox[3]) / 2;
      const dx = (bbox[2] - bbox[0]) * 0.26;
      const dy = (bbox[3] - bbox[1]) * 0.26;

      // 1. Kolorowa folia na powierzchni + bryła podpowierzchniowa (Subsurface)
      const foilEntity = viewer.entities.add({
        polygon: {
          hierarchy: Cesium.Cartesian3.fromDegreesArray([
            cx - dx, cy - dy,
            cx + dx, cy - dy,
            cx + dx, cy + dy,
            cx - dx, cy + dy
          ]),
          height: 25,
          extrudedHeight: -650, // Sięga 650 m w głąb ziemi — widoczna po włączeniu Subsurface!
          material: Cesium.Color.fromCssColorString('#10b981').withAlpha(0.32),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString('#6ee7b7'),
          outlineWidth: 2
        }
      });
      entitiesRef.current.push(foilEntity);

      // 2. Punkty z Oceanu unoszące się nad i pod ziemią
      for (const feat of res.data.features) {
        const [lon, lat] = feat.geometry.coordinates;
        const ptEntity = viewer.entities.add({
          position: Cesium.Cartesian3.fromDegrees(lon, lat, 60),
          point: {
            pixelSize: 13,
            color: Cesium.Color.fromCssColorString('#fb7185'),
            outlineColor: Cesium.Color.fromCssColorString('#fff1f2'),
            outlineWidth: 2
          },
          label: {
            text: feat.properties.title.slice(0, 28),
            font: '600 12px system-ui, sans-serif',
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -18)
          },
          properties: {
            smokeFeature: feat
          }
        });
        entitiesRef.current.push(ptEntity);
      }
    } catch (err) {
      setStatusText(null);
      setErrorText(err instanceof Error ? err.message : 'Błąd połączenia z Oceanem');
    } finally {
      setBusy(false);
    }
  };

  const focusKeyword = (kw: string) => {
    const viewer = viewerRef.current;
    const Cesium = window.Cesium;
    if (!viewer || !Cesium || !smoke) return;
    const feat = smoke.data.features.find((f) =>
      `${f.properties.title} ${f.properties.source_title}`.toLowerCase().includes(kw.toLowerCase())
    );
    if (!feat) return;
    const [lon, lat] = feat.geometry.coordinates;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat - 0.015, 2200),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 },
      duration: 1.2
    });
    setSelected(feat);
  };

  // Obsługa płynnego przeciągania samej lupy palcem / myszą
  const onLensPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!lensPos) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      offsetX: e.clientX - lensPos.x,
      offsetY: e.clientY - lensPos.y
    };
  };

  const onLensPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    setLensPos({
      x: e.clientX - dragRef.current.offsetX,
      y: e.clientY - dragRef.current.offsetY
    });
  };

  const onLensPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const attrEntries = selected
    ? Object.entries(selected.properties.attributes || {})
        .filter(([, v]) => v != null && String(v).trim() !== '')
        .slice(0, 6)
    : [];

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden', background: '#020617' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Ciemnozielona lupa butelkowa v4.5 — w pełni przeciągalna palcem */}
      {lensPos && (
        <div
          onPointerDown={onLensPointerDown}
          onPointerMove={onLensPointerMove}
          onPointerUp={onLensPointerUp}
          onPointerCancel={onLensPointerUp}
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
            boxShadow: smoke && smoke.resolved_points_count > 0
              ? '0 12px 24px rgba(0, 0, 0, 0.35), 0 0 12px 3px rgba(123, 173, 91, 0.38), 0 0 20px 4px rgba(208, 170, 83, 0.22)'
              : '0 12px 24px rgba(0, 0, 0, 0.35)',
            transition: dragRef.current.active ? 'none' : 'left 260ms ease-out, top 260ms ease-out, box-shadow 350ms ease'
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
                        color: '#fff',
                        textShadow: '0 1px 2px #3d0007',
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

      {/* Suwak Przekroju Podpowierzchniowego (Subsurface) */}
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
          background: 'rgba(6, 46, 36, 0.85)',
          border: '1px solid rgba(110, 231, 183, 0.5)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          color: '#ecfdf5',
          fontSize: 12,
          fontFamily: 'system-ui, sans-serif'
        }}
      >
        <span style={{ fontWeight: 700 }}>Przekrój (Subsurface)</span>
        <input
          type="range"
          min={0}
          max={100}
          value={subsurface}
          onChange={(e) => setSubsurface(Number(e.target.value))}
          style={{ width: 110, accentColor: '#10b981' }}
        />
        <span style={{ minWidth: 32, textAlign: 'right' }}>{subsurface}%</span>
      </div>

      {!ready && !errorText && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            padding: '8px 14px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.88)',
            color: '#a7f3d0',
            fontSize: 12,
            fontFamily: 'system-ui, sans-serif'
          }}
        >
          Ładuję globus CesiumJS 3D + Geoportal HD...
        </div>
      )}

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
        </div>
      )}
    </div>
  );
}
