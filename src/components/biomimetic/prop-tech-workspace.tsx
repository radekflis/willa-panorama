"use client";

import React, { useEffect, useRef, useState } from "react";
import { importLibrary, setOptions } from "@googlemaps/js-api-loader";
import { Mic, MicOff } from "lucide-react";
import type { PropertyDetailData } from "./biomimetic-property-detail";
import type { GeoIntentResult } from "@/app/api/geo/intent/route";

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
type SpeechResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const layers: Array<{ type: LayerType; label: string }> = [
  { type: "macrostrat", label: "Geologia Macrostrat" },
  { type: "alphaearth_similarity", label: "AlphaEarth 10×10m" },
  { type: "sentinel2_minerals", label: "Minerały Sentinel-2" },
  { type: "landsat9_thermal", label: "Termika Landsat-9" },
];
let loaderConfigured = false;

function layerFromQuery(query: string): LayerType {
  if (/alphaearth|embedding|podobieństw/i.test(query)) return "alphaearth_similarity";
  if (/landsat|termik|ciepł|temperatur/i.test(query)) return "landsat9_thermal";
  if (/sentinel|minerał|mied[zź]|żelaz/i.test(query)) return "sentinel2_minerals";
  return "macrostrat";
}

export function PropTechWorkspace(_props: { properties: WorkspaceProperty[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const overlayRef = useRef<google.maps.ImageMapType | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const speechRecognition = useRef<SpeechRecognitionLike | null>(null);
  const opacityRef = useRef(0.72);
  const [query, setQuery] = useState("");
  const [activeLayer, setActiveLayer] = useState<RasterLayer | null>(null);
  const [opacity, setOpacity] = useState(72);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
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
          center: { lat: 50.967, lng: 16.615 },
          zoom: 12,
          mapTypeId: "satellite",
          tilt: 45,
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: false,
        });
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
      speechRecognition.current?.stop();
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

  async function loadLayer(type: LayerType, point?: { lat: number; lng: number }, controller?: AbortController) {
    const map = mapRef.current;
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
  }

  async function submitQuery(event: React.FormEvent) {
    event.preventDefault();
    const topic = query.trim();
    const map = mapRef.current;
    const center = map?.getCenter();
    if (!topic || !map || !center) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/geo/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ query: topic, currentLat: center.lat(), currentLng: center.lng() }),
      });
      const result: GeoIntentResult & { error?: string } = await response.json();
      if (!response.ok) throw new Error(result.error || `Intencja: HTTP ${response.status}`);
      if (controller.signal.aborted) return;
      const target = { lat: result.targetLat, lng: result.targetLng };
      map.setCenter(target);
      map.setZoom(Math.max(2, Math.min(19, Math.round(Math.log2(40075016 / result.targetRange)))));
      await loadLayer(layerFromQuery(topic), target, controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Nie udało się rozpoznać intencji:", error);
      setNotice(error instanceof Error ? error.message : "Nie udało się rozpoznać intencji.");
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  }

  function toggleDictation() {
    if (speechRecognition.current) {
      speechRecognition.current.stop();
      speechRecognition.current = null;
      setListening(false);
      return;
    }
    const browserWindow = window as Window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition = browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setNotice("Dyktowanie nie jest obsługiwane w tej przeglądarce.");
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "pl-PL";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[event.results.length - 1]?.[0]?.transcript;
      if (transcript) setQuery((previous) => `${previous}${previous ? " " : ""}${transcript.trim()}`);
    };
    recognition.onend = () => {
      speechRecognition.current = null;
      setListening(false);
    };
    recognition.onerror = () => {
      setNotice("Nie udało się rozpoznać mowy. Spróbuj ponownie.");
      speechRecognition.current = null;
      setListening(false);
    };
    speechRecognition.current = recognition;
    setNotice(null);
    setListening(true);
    recognition.start();
  }

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-neutral-900">
      <div ref={containerRef} className="absolute inset-0" aria-label="Mapa satelitarna" />
      {(activeLayer || notice || busy) && <div className="absolute inset-x-0 top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-1 bg-slate-950/40 px-3 py-2 text-xs text-white backdrop-blur-sm">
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
      <div className="pointer-events-none absolute left-1/2 top-1/2 z-40 -translate-x-1/2 -translate-y-1/2">
        <div className="bottle-crystal-lens pointer-events-auto flex min-h-[150px] w-[330px] max-w-[92vw] flex-col justify-between px-2 py-2 text-xs">
          <div className="grid grid-cols-2 gap-1.5">
            {layers.map((layer) => <button key={layer.type} type="button" disabled={!mapReady || (busy && layer.type !== "macrostrat")} onClick={() => void loadLayer(layer.type)} className="ruby-bottle-link flex min-h-9 justify-center rounded-full px-2 py-1 disabled:opacity-50">{layer.label}</button>)}
          </div>
          <form className="mt-3 flex items-center gap-1 border-t border-emerald-100/15 pt-1" onSubmit={submitQuery}>
            <input autoFocus aria-label="Wpisz lub podyktuj intencję geograficzną" autoComplete="off" maxLength={1000} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Wpisz cel lub intencję…" className="min-w-0 flex-1 bg-transparent px-1 py-2 text-inherit outline-none" />
            <button type="button" onClick={toggleDictation} aria-label={listening ? "Zatrzymaj dyktowanie" : "Dyktuj po polsku"} aria-pressed={listening} className="inline-flex size-9 items-center justify-center rounded-full hover:bg-white/10">
              {listening ? <MicOff aria-hidden="true" size={17} /> : <Mic aria-hidden="true" size={17} />}
            </button>
            <button type="submit" disabled={!query.trim() || !mapReady || busy} className="rounded-full border border-emerald-100/30 px-3 py-2 font-semibold hover:bg-white/10 disabled:opacity-50">Go</button>
          </form>
        </div>
      </div>
    </main>
  );
}
