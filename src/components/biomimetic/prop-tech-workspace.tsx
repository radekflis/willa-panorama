"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { importLibrary, setOptions } from "@googlemaps/js-api-loader";
import SprytoLupaOverlay, {
  type IntentCategory,
  type LupaPoint,
} from "@/components/SprytoLupaOverlay";
import {
  BiomimeticPropertyDetail,
  type PropertyDetailData,
} from "./biomimetic-property-detail";

export interface WorkspaceProperty extends PropertyDetailData {
  priceNumeric: number;
  priceShort: string;
  imageUrl: string;
  lat: number;
  lng: number;
}

type LayerType = "macrostrat" | "alphaearth_similarity" | "sentinel2_minerals" | "landsat9_thermal";
type RasterLayer = {
  tileUrl: string;
  title: string;
  legend: Array<{ color: string; label: string }>;
  source: string;
  note?: string;
  requiresGeeSetup?: boolean;
};
type LupaTarget = {
  id: string;
  label: string;
  category: Exclude<IntentCategory, "all">;
  lat: number;
  lng: number;
  actionType: LupaPoint["actionType"];
  propertyId?: string;
  layer?: LayerType;
};

let loaderConfigured = false;
const DEFAULT_POINT = { lat: 50.967, lng: 16.615 };
const LAYERS_ENABLED = false;

export function PropTechWorkspace({ properties }: { properties: WorkspaceProperty[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const overlayRef = useRef<google.maps.ImageMapType | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const opacityRef = useRef(0.72);
  const projectLupaPointsRef = useRef<() => void>(() => {});
  const propertiesRef = useRef(properties);
  const lupaTargetsRef = useRef<LupaTarget[]>([]);
  propertiesRef.current = properties;
  const [activeLayer, setActiveLayer] = useState<RasterLayer | null>(null);
  const [opacity, setOpacity] = useState(72);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [lupaPoints, setLupaPoints] = useState<LupaPoint[]>([]);
  const [selectedProperty, setSelectedProperty] = useState<WorkspaceProperty | null>(null);

  const lupaTargets = useMemo<LupaTarget[]>(() => {
    if (!LAYERS_ENABLED) return [];

    if (properties.length === 0) {
      return [
        {
          id: "centrum-dzialki",
          label: "Analiza działki",
          category: "dzialki",
          ...DEFAULT_POINT,
          actionType: "layer",
          layer: "macrostrat",
        },
        {
          id: "centrum-energia",
          label: "Energia terenu",
          category: "energia",
          ...DEFAULT_POINT,
          actionType: "layer",
          layer: "sentinel2_minerals",
        },
        {
          id: "centrum-natura",
          label: "Natura terenu",
          category: "natura",
          ...DEFAULT_POINT,
          actionType: "layer",
          layer: "alphaearth_similarity",
        },
      ];
    }

    return properties.flatMap((property) => [
      {
        id: `${property.id}-details`,
        label: property.title,
        category: "dzialki" as const,
        lat: property.lat,
        lng: property.lng,
        actionType: "native" as const,
        propertyId: property.id,
      },
      {
        id: `${property.id}-energia`,
        label: `Energia · ${property.title}`,
        category: "energia" as const,
        lat: property.lat,
        lng: property.lng,
        actionType: "layer" as const,
        propertyId: property.id,
        layer: "sentinel2_minerals" as const,
      },
      {
        id: `${property.id}-natura`,
        label: `Natura · ${property.title}`,
        category: "natura" as const,
        lat: property.lat,
        lng: property.lng,
        actionType: "layer" as const,
        propertyId: property.id,
        layer: "alphaearth_similarity" as const,
      },
    ]);
  }, [properties]);
  lupaTargetsRef.current = lupaTargets;

  useEffect(() => {
    projectLupaPointsRef.current();
  }, [lupaTargets]);

  useEffect(() => {
    let cancelled = false;
    let projectionCleanup = () => {};
    const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    if (!key) {
      setNotice("Brak NEXT_PUBLIC_GOOGLE_MAPS_API_KEY. Mapa jest niedostępna.");
      return;
    }
    async function initialize(apiKey: string) {
      try {
        if (!loaderConfigured) {
          setOptions({ key: apiKey, v: "beta", language: "pl", region: "PL" });
          loaderConfigured = true;
        }
        const { Map } = await importLibrary("maps");
        if (cancelled || !containerRef.current) return;
        mapRef.current = new Map(containerRef.current, {
          center: DEFAULT_POINT,
          zoom: 12,
          mapTypeId: "satellite",
          tilt: 45,
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: false,
        });

        const map = mapRef.current;
        map.overlayMapTypes.clear();
        const projectionOverlay = new google.maps.OverlayView();
        let projectionFrame = 0;
        const projectPoints = () => {
          projectionFrame = 0;
          const projection = projectionOverlay.getProjection();
          const container = containerRef.current;
          if (!projection || !container) return;
          const rect = container.getBoundingClientRect();
          const points = lupaTargetsRef.current.flatMap((target) => {
            const pixel = projection.fromLatLngToContainerPixel(
              new google.maps.LatLng(target.lat, target.lng)
            );
            if (!pixel || !Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) return [];
            return [{
              id: target.id,
              label: target.label,
              category: target.category,
              x: rect.left + pixel.x,
              y: rect.top + pixel.y,
              actionType: target.actionType,
            }];
          });
          if (!cancelled) setLupaPoints(points);
        };
        const scheduleProjection = () => {
          if (projectionFrame) cancelAnimationFrame(projectionFrame);
          projectionFrame = requestAnimationFrame(projectPoints);
        };
        projectionOverlay.onAdd = scheduleProjection;
        projectionOverlay.draw = scheduleProjection;
        projectionOverlay.setMap(map);
        projectLupaPointsRef.current = scheduleProjection;
        const listeners = [
          map.addListener("bounds_changed", scheduleProjection),
          map.addListener("zoom_changed", scheduleProjection),
          map.addListener("heading_changed", scheduleProjection),
          map.addListener("tilt_changed", scheduleProjection),
        ];
        const resizeObserver = new ResizeObserver(scheduleProjection);
        resizeObserver.observe(containerRef.current);
        projectionCleanup = () => {
          if (projectionFrame) cancelAnimationFrame(projectionFrame);
          listeners.forEach((listener) => listener.remove());
          resizeObserver.disconnect();
          projectionOverlay.setMap(null);
          projectLupaPointsRef.current = () => {};
        };
        scheduleProjection();
        setMapReady(true);
      } catch (error) {
        console.error("Nie udało się uruchomić mapy:", error);
        if (!cancelled) setNotice("Nie udało się uruchomić Google Maps. Sprawdź konfigurację klucza.");
      }
    }
    void initialize(key);
    return () => {
      cancelled = true;
      requestRef.current?.abort();
      projectionCleanup();
      mapRef.current?.overlayMapTypes.clear();
      mapRef.current = null;
      overlayRef.current = null;
    };
  }, []);

  function closeLayer() {
    requestRef.current?.abort();
    requestRef.current = null;
    mapRef.current?.overlayMapTypes.clear();
    overlayRef.current = null;
    setActiveLayer(null);
    setBusy(false);
    setNotice(null);
  }

  const loadLayer = useCallback(async (
    type: LayerType,
    point?: { lat: number; lng: number },
    controller?: AbortController
  ) => {
    const map = mapRef.current;
    if (!LAYERS_ENABLED) {
      requestRef.current?.abort();
      requestRef.current = null;
      map?.overlayMapTypes.clear();
      overlayRef.current = null;
      setActiveLayer(null);
      setBusy(false);
      return;
    }
    const center = point ?? map?.getCenter()?.toJSON();
    if (!map || !center) {
      setNotice("Mapa nie jest jeszcze dostępna.");
      return;
    }
    if (!controller) {
      requestRef.current?.abort();
      controller = new AbortController();
      requestRef.current = controller;
    }
    const currentRequest = controller;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/geo/raster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: currentRequest.signal,
        body: JSON.stringify({ layerType: type, ...center }),
      });
      const result: RasterLayer & { error?: string } = await response.json();
      if (!response.ok) throw new Error(result.error || `Warstwa: HTTP ${response.status}`);
      if (currentRequest.signal.aborted) return;
      const tileUrl = result.tileUrl;
      const overlay = new google.maps.ImageMapType({
        getTileUrl: (coord, zoom) => {
          const count = 2 ** zoom;
          if (coord.y < 0 || coord.y >= count) return "";
          const x = ((coord.x % count) + count) % count;
          return tileUrl.replace("{z}", String(zoom)).replace("{x}", String(x)).replace("{y}", String(coord.y));
        },
        tileSize: new google.maps.Size(256, 256),
        opacity: opacityRef.current,
        name: result.title,
      });
      map.overlayMapTypes.clear();
      map.overlayMapTypes.push(overlay);
      overlayRef.current = overlay;
      setActiveLayer(result);
      setNotice(result.note ?? null);
    } catch (error) {
      if (currentRequest.signal.aborted) return;
      console.error("Nie udało się otworzyć warstwy:", error);
      setNotice(error instanceof Error ? error.message : "Nie udało się otworzyć warstwy.");
    } finally {
      if (requestRef.current === currentRequest) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  }, []);

  const activateLupaPoint = useCallback((point: LupaPoint) => {
    if (!LAYERS_ENABLED && point.actionType !== "native") return;
    const target = lupaTargetsRef.current.find((item) => item.id === point.id);
    if (!target) return;
    if (point.actionType === "native" && target.propertyId) {
      const property = propertiesRef.current.find((item) => item.id === target.propertyId);
      if (property) setSelectedProperty(property);
      return;
    }
    if (point.actionType === "layer" && target.layer) {
      void loadLayer(target.layer, { lat: target.lat, lng: target.lng });
    }
  }, [loadLayer]);

  return (
    <>
      <main className="relative h-[100dvh] w-full overflow-hidden bg-neutral-900">
        <div ref={containerRef} className="absolute inset-0" aria-label="Mapa satelitarna" />
        {LAYERS_ENABLED && (activeLayer || notice || busy) && <div className="absolute inset-x-0 top-14 z-40 flex flex-wrap items-center gap-x-3 gap-y-1 bg-slate-950/40 px-3 py-2 text-xs text-white backdrop-blur-sm">
          {activeLayer && <>
            <strong>{activeLayer.title}</strong>
            <span className="text-white/75">{activeLayer.source}</span>
            <label className="flex items-center gap-1">
              Przezroczystość
              <input type="range" min="0" max="100" value={opacity} onChange={(event) => {
                const value = Number(event.target.value);
                setOpacity(value);
                opacityRef.current = value / 100;
                overlayRef.current?.setOpacity(value / 100);
              }} aria-label="Przezroczystość warstwy" className="w-20" />
              {opacity}%
            </label>
            <div className="flex flex-wrap gap-2" aria-label="Legenda">
              {activeLayer.legend.map((item) => <span key={item.label} className="flex items-center gap-1"><i className="size-2.5 rounded-sm" style={{ backgroundColor: item.color }} />{item.label}</span>)}
            </div>
            <button type="button" onClick={closeLayer} className="rounded border border-white/30 px-2 py-1 hover:bg-white/10">Wyłącz warstwę</button>
          </>}
          {busy && <span role="status">Ładowanie…</span>}
          {notice && <span role="status" className="text-amber-100">{notice}</span>}
        </div>}
        {selectedProperty && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm"
            onClick={() => setSelectedProperty(null)}
          >
            <BiomimeticPropertyDetail
              property={selectedProperty}
              onClose={() => setSelectedProperty(null)}
            />
          </div>
        )}
      </main>
      {mapReady && (
        <SprytoLupaOverlay
          points={lupaPoints}
          mainMap={mapRef.current}
          onPointActivate={activateLupaPoint}
        />
      )}
    </>
  );
}
