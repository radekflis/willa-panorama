"use client";

import React, { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import {
  BiomimeticPropertyMap,
  type MapScanTarget,
  type PropertyMapHandle,
} from "./biomimetic-property-map";
import type { PropertyDetailData } from "./biomimetic-property-detail";
import type { GeoIntentResult } from "@/app/api/geo/intent/route";
import type { GeoLayer, GeoLayerMarker } from "@/lib/geo-layer";
import type { ScienceSources } from "@/lib/geo-science";

export interface WorkspaceProperty extends PropertyDetailData {
  priceNumeric: number;
  priceShort: string;
  imageUrl: string;
  lat: number;
  lng: number;
}

type LayerFrame = { layer: GeoLayer; target: MapScanTarget; trail: string[]; sources?: ScienceSources };
type SelectedLayerMarker = { marker: GeoLayerMarker; target: MapScanTarget; trail: string[] };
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

export function PropTechWorkspace(_props: { properties: WorkspaceProperty[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const speechRecognition = useRef<SpeechRecognitionLike | null>(null);
  const mapRef = useRef<PropertyMapHandle>(null);
  const layerRequest = useRef<AbortController | null>(null);
  const intentTrailRef = useRef<string[]>([]);
  const [query, setQuery] = useState("");
  const [intentResult, setIntentResult] = useState<GeoIntentResult | null>(null);
  const [intentBusy, setIntentBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [intentNotice, setIntentNotice] = useState<string | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<MapScanTarget | null>(null);
  const [intentTrail, setIntentTrail] = useState<string[]>([]);
  const [layerOpen, setLayerOpen] = useState(false);
  const [layers, setLayers] = useState<LayerFrame[]>([]);
  const [layerBusy, setLayerBusy] = useState(false);
  const [layerError, setLayerError] = useState<string | null>(null);
  const [selectedLayerMarker, setSelectedLayerMarker] = useState<SelectedLayerMarker | null>(null);
  const currentLayer = layers[layers.length - 1];

  useEffect(() => () => {
    speechRecognition.current?.stop();
    layerRequest.current?.abort();
  }, []);

  function closeLayer() {
    layerRequest.current?.abort();
    layerRequest.current = null;
    mapRef.current?.clearGeoLayer();
    setSelectedLayerMarker(null);
    setLayerOpen(false);
    setLayerBusy(false);
    setLayerError(null);
    setLayers([]);
  }

  async function openLayer(topic: string, target: MapScanTarget, trail: string[], parent?: LayerFrame) {
    layerRequest.current?.abort();
    mapRef.current?.clearGeoLayer();
    setSelectedLayerMarker(null);
    const controller = new AbortController();
    layerRequest.current = controller;
    const sources = parent?.sources;
    if (!parent) setLayers([]);
    setLayerOpen(true);
    setLayerBusy(true);
    setLayerError(null);
    try {
      const response = await fetch("/api/geo/layer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          lat: target.lat, lng: target.lng, range: target.range, topic,
          parentLayerTitle: parent?.layer.title, intentTrail: trail,
          macrostrat: sources?.macrostrat ?? undefined,
          nasa: sources?.nasa ?? undefined,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `Warstwa: HTTP ${response.status}`);
      if (controller.signal.aborted) return;
      const layer = result as GeoLayer;
      mapRef.current?.drawGeoLayer(layer);
      setLayers((previous) => [...(parent ? previous : []), { layer, target, trail, sources }]);
      const diagnosticMarker = layer.markers.find((marker) => marker.id === "layer-diagnostic");
      if (diagnosticMarker) setSelectedLayerMarker({ marker: diagnosticMarker, target, trail });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Nie udało się otworzyć warstwy:", error);
      setLayerError(error instanceof Error ? error.message : "Nie udało się otworzyć warstwy.");
    } finally {
      if (layerRequest.current === controller) {
        layerRequest.current = null;
        setLayerBusy(false);
      }
    }
  }

  async function handleRubyLinkClick(label: string, action: "layer" | "fly", topic: string) {
    const nextTrail = [...intentTrailRef.current, label].slice(-5);
    intentTrailRef.current = nextTrail;
    setIntentTrail(nextTrail);
    if (action === "layer") {
      const target = selectedTarget;
      if (target) void openLayer(topic, target, nextTrail);
      return;
    }
    const result = await runIntent(topic);
    if (result) {
      const target = { lat: result.targetLat, lng: result.targetLng, range: result.targetRange, surgeScore: "SCAN" as const };
      void openLayer(topic, target, nextTrail);
    }
  }

  async function runIntent(value: string): Promise<GeoIntentResult | null> {
    setIntentBusy(true);
    setIntentNotice(null);
    setIntentResult(null);
    try {
      const center = mapRef.current?.getCenter();
      if (!center) throw new Error("Mapa 3D nie jest dostępna.");
      const response = await fetch("/api/geo/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: value, currentLat: center.lat, currentLng: center.lng }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `Intencja: HTTP ${response.status}`);
      const intent = result as GeoIntentResult;
      const target = { lat: intent.targetLat, lng: intent.targetLng };
      mapRef.current?.flyToPoint(target, intent.targetRange);
      setSelectedTarget({ ...target, range: intent.targetRange, surgeScore: "SCAN" });
      setIntentResult(intent);
      return intent;
    } catch (error) {
      console.error("Nie udało się rozpoznać intencji:", error);
      setIntentNotice(error instanceof Error ? error.message : "Nie udało się rozpoznać intencji.");
      return null;
    } finally {
      setIntentBusy(false);
    }
  }

  async function submitQuery(event: React.FormEvent) {
    event.preventDefault();
    const topic = query.trim();
    if (!topic) return;
    await runIntent(topic);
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
      setIntentNotice("Dyktowanie nie jest obsługiwane w tej przeglądarce.");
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
      setIntentNotice("Nie udało się rozpoznać mowy. Spróbuj ponownie.");
      speechRecognition.current = null;
      setListening(false);
    };
    speechRecognition.current = recognition;
    setIntentNotice(null);
    setListening(true);
    recognition.start();
  }

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-neutral-900">
      <BiomimeticPropertyMap
        ref={mapRef}
        onMapError={() => {}}
        onPoint={() => {}}
        onLiveScan={() => {}}
        onPlaceLoading={() => {}}
        onPlace={() => {}}
        onLayerMarker={(marker) => {
          if (!currentLayer) return;
          setSelectedLayerMarker({ marker, target: currentLayer.target, trail: currentLayer.trail });
        }}
      />

      {(layerOpen || layers.length > 0) && <div className="fixed inset-x-0 top-0 z-30 flex min-h-11 items-center gap-3 border-b border-white/10 bg-slate-950/35 px-3 py-1.5 text-white backdrop-blur-sm sm:px-5">
        <nav aria-label="Warstwy geograficzne" className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto text-xs text-white/85">
          <button type="button" onClick={closeLayer} className="shrink-0 hover:text-white">Mapa</button>
          {layers.map((frame, index) => <React.Fragment key={`${frame.layer.title}-${index}`}>
            <span aria-hidden="true" className="text-white/40">/</span>
            <button type="button" aria-current={index === layers.length - 1 ? "page" : undefined} onClick={() => {
              layerRequest.current?.abort();
              layerRequest.current = null;
              setLayerBusy(false);
              setLayerError(null);
              setSelectedLayerMarker(null);
              intentTrailRef.current = frame.trail;
              setIntentTrail(frame.trail);
              setLayers((previous) => previous.slice(0, index + 1));
              mapRef.current?.drawGeoLayer(frame.layer);
            }} className="max-w-36 shrink-0 truncate hover:text-white">{frame.layer.title}</button>
          </React.Fragment>)}
        </nav>
        <div aria-label="Legenda mapy" className="hidden shrink-0 items-center gap-2 text-[10px] text-white/75 sm:flex">
          <span className="flex items-center gap-1"><i className="size-2 rounded-full bg-[#ef4444]" />Kopalnia</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full bg-[#f59e0b]" />Złoże</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full bg-[#06b6d4]" />Hipoteza</span>
        </div>
        {layerBusy && <span role="status" className="hidden shrink-0 text-[11px] text-cyan-100 sm:block">Rysuję warstwę…</span>}
        {layerError && <span role="alert" className="max-w-36 truncate text-[11px] text-rose-200">{layerError}</span>}
        <button type="button" onClick={closeLayer} className="shrink-0 rounded border border-white/20 px-2 py-1 text-[11px] hover:bg-white/10">Zamknij warstwę</button>
      </div>}

      {selectedLayerMarker && <aside className="fixed bottom-4 right-4 z-30 w-[min(300px,calc(100vw-2rem))] rounded-lg border border-white/20 bg-slate-950/55 p-3 text-white shadow-xl backdrop-blur-md sm:bottom-6 sm:right-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wide text-cyan-100/70">{selectedLayerMarker.marker.category}{selectedLayerMarker.marker.probability == null ? "" : ` · ${selectedLayerMarker.marker.probability}%`}</p>
            <h2 className="mt-1 truncate text-sm font-semibold">{selectedLayerMarker.marker.name}</h2>
          </div>
          <button type="button" onClick={() => setSelectedLayerMarker(null)} aria-label="Zamknij szczegóły punktu" className="shrink-0 px-1 text-white/70 hover:text-white">×</button>
        </div>
        <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-white/80">{selectedLayerMarker.marker.detail}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {selectedLayerMarker.marker.externalUrl && <a href={selectedLayerMarker.marker.externalUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-cyan-200 underline underline-offset-2">{selectedLayerMarker.marker.externalLabel || "Źródło"} ↗</a>}
          {selectedLayerMarker.marker.nextLayerTopic && <button type="button" disabled={layerBusy} onClick={() => {
            const trail = [...selectedLayerMarker.trail, selectedLayerMarker.marker.name].slice(-5);
            intentTrailRef.current = trail;
            setIntentTrail(trail);
            if (!currentLayer) return;
            void openLayer(selectedLayerMarker.marker.nextLayerTopic!, selectedLayerMarker.target, trail, currentLayer);
          }} className="ruby-bottle-link rounded-full px-2.5 py-1 text-[11px] disabled:opacity-50">Następna warstwa</button>}
        </div>
      </aside>}

        <div className="pointer-events-none fixed left-1/2 top-1/2 z-40 w-[min(90vw,520px)] -translate-x-1/2 -translate-y-1/2">
          <div
            className={`bottle-crystal-lens pointer-events-auto relative flex ${intentResult || intentBusy || intentNotice ? "h-[112px]" : "h-[48px]"} w-[min(90vw,360px)] flex-col overflow-hidden rounded-[10px] text-[12px] leading-[1.35] font-medium`}
          >
            {(intentResult || intentBusy || intentNotice) && (
              <div className="relative z-10 min-h-0 flex-1 overflow-hidden px-3 pt-2">
                {intentBusy && <p role="status" className="truncate text-emerald-100">Zderzacz analizuje intencję…</p>}
                {intentNotice && <p role="alert" className="truncate text-rose-100">{intentNotice}</p>}
                {intentResult && <>
                  <p className="truncate text-emerald-50">{intentResult.shortVerdict}</p>
                  <div className="mt-1 flex max-h-[52px] flex-wrap content-start gap-1 overflow-hidden">
                    {intentResult.rubyLinks.slice(0, 3).map((link, index) => <button
                      key={`${link.label}-${index}`}
                      type="button"
                      disabled={layerBusy || intentBusy}
                      className="ruby-bottle-link inline-flex min-h-6 max-w-full items-center rounded-full px-2 py-1 text-left text-[10px] transition-transform active:scale-95 disabled:opacity-50"
                      onClick={() => void handleRubyLinkClick(link.label, link.action, link.topic)}
                    >{link.label}</button>)}
                  </div>
                </>}
              </div>
            )}
            <form id="bottle-ai-form" className="relative z-20 flex h-10 shrink-0 min-w-0 items-center gap-1 border-t border-emerald-100/15 px-2 py-1" onSubmit={submitQuery}>
              <div className="relative min-w-0 flex-1 overflow-hidden">
                <input
                  ref={inputRef}
                  autoFocus
                  aria-label="Wpisz lub podyktuj intencję geograficzną"
                  autoComplete="off"
                  maxLength={1000}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder=""
                  className="caret-emerald-300 relative w-full bg-transparent px-1 py-2 text-inherit outline-none"
                />
              </div>
              <button type="button" onClick={toggleDictation} aria-label={listening ? "Zatrzymaj dyktowanie" : "Dyktuj po polsku"} title={listening ? "Zatrzymaj dyktowanie" : "Dyktuj po polsku"} className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-emerald-100 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-emerald-200" aria-pressed={listening}>
                {listening ? <MicOff aria-hidden="true" size={17} /> : <Mic aria-hidden="true" size={17} />}
              </button>
              <button type="submit" disabled={!query.trim() || intentBusy} className="min-h-9 shrink-0 rounded-full border border-emerald-100/30 px-3 text-xs font-semibold text-emerald-50 hover:bg-emerald-200/10 focus-visible:outline-2 focus-visible:outline-emerald-200 disabled:opacity-50">
                Go
              </button>
            </form>
          </div>
        </div>
    </main>
  );
}
