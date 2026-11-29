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
import type { GeoLayer } from "@/lib/geo-layer";
import type { ScienceSources } from "@/lib/geo-science";

export interface WorkspaceProperty extends PropertyDetailData {
  priceNumeric: number;
  priceShort: string;
  imageUrl: string;
  lat: number;
  lng: number;
}

type LayerFrame = { layer: GeoLayer; target: MapScanTarget; trail: string[]; sources?: ScienceSources };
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

const METRIC_ACCENTS = {
  emerald: "border-emerald-400/40 text-emerald-300",
  amber: "border-amber-400/40 text-amber-300",
  rose: "border-rose-400/40 text-rose-300",
  cyan: "border-cyan-400/40 text-cyan-300",
};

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
  const currentLayer = layers[layers.length - 1];

  useEffect(() => () => {
    speechRecognition.current?.stop();
    layerRequest.current?.abort();
  }, []);

  function closeLayer() {
    layerRequest.current?.abort();
    layerRequest.current = null;
    setLayerOpen(false);
    setLayerBusy(false);
    setLayerError(null);
    setLayers([]);
  }

  async function openLayer(topic: string, target: MapScanTarget, trail: string[], parent?: LayerFrame) {
    layerRequest.current?.abort();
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
      setLayers((previous) => [...(parent ? previous : []), { layer: result as GeoLayer, target, trail, sources }]);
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
      />

      <section
        aria-label="Warstwa danych"
        aria-hidden={!layerOpen}
        className={`fixed inset-0 z-30 origin-center transform-gpu overflow-y-auto bg-slate-950/75 text-slate-100 backdrop-blur-md transition-all duration-700 ease-out ${layerOpen ? "pointer-events-auto scale-100 opacity-100" : "pointer-events-none scale-50 opacity-0"}`}
      >
          <div className="mx-auto max-w-6xl px-4 pb-12 pt-[calc(50dvh+84px)] sm:px-8">
            <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
              <nav aria-label="Ścieżka warstw" className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
                <button type="button" onClick={closeLayer} className="hover:text-white underline">Mapa</button>
                {layers.map((frame, index) => (
                  <React.Fragment key={index}>
                    <span aria-hidden="true">→</span>
                    <button type="button" aria-current={index === layers.length - 1 ? "page" : undefined} onClick={() => {
                      layerRequest.current?.abort();
                      layerRequest.current = null;
                      setLayerBusy(false);
                      setLayerError(null);
                      intentTrailRef.current = frame.trail;
                      setIntentTrail(frame.trail);
                      setLayers((previous) => previous.slice(0, index + 1));
                    }} className="underline hover:text-white">{frame.layer.title}</button>
                  </React.Fragment>
                ))}
              </nav>
              <button type="button" onClick={closeLayer} className="rounded-full border border-slate-400 px-4 py-2 text-sm hover:bg-white/10">Zamknij warstwę</button>
            </div>
            {layerBusy && <p role="status" className="mb-6 text-cyan-200">Zderzacz analizuje warstwę…</p>}
            {layerError && <p role="alert" className="mb-6 rounded-xl border border-rose-400/50 bg-rose-950/70 p-4 text-rose-100">{layerError}</p>}
            {currentLayer && (
              <div className="space-y-8">
                <header>
                  <p className="text-sm font-bold uppercase tracking-widest text-cyan-300">{currentLayer.layer.category}</p>
                  <h1 className="mt-2 text-3xl font-bold sm:text-5xl">{currentLayer.layer.title}</h1>
                </header>
                <div className="grid gap-6 rounded-2xl border border-cyan-400/30 bg-slate-900/80 p-6 md:grid-cols-[minmax(180px,1fr)_2fr]">
                  <div>
                    <p className="text-5xl font-bold text-cyan-300">{currentLayer.layer.confidenceScore}%</p>
                    <p className="mt-2 text-sm text-slate-300">{currentLayer.layer.confidenceLabel}</p>
                    <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="Pewność Zderzacza" aria-valuemin={0} aria-valuemax={100} aria-valuenow={currentLayer.layer.confidenceScore}>
                      <div className="h-full rounded-full bg-cyan-400" style={{ width: `${currentLayer.layer.confidenceScore}%` }} />
                    </div>
                  </div>
                  <p className="text-lg leading-relaxed text-white">{currentLayer.layer.executiveVerdict}</p>
                </div>
                {currentLayer.layer.metrics.length > 0 && <section>
                  <h2 className="mb-4 text-xl font-semibold">Metryki</h2>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {currentLayer.layer.metrics.map((metric, index) => <div key={index} className={`rounded-xl border bg-slate-900/80 p-4 ${METRIC_ACCENTS[metric.accent]}`}>
                      <p className="text-sm text-slate-300">{metric.label}</p><p className="mt-2 font-semibold">{metric.value}</p>
                    </div>)}
                  </div>
                </section>}
                {currentLayer.layer.hotspots.length > 0 && <section>
                  <h2 className="mb-4 text-xl font-semibold">Hotspoty</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {currentLayer.layer.hotspots.map((hotspot, index) => <button key={index} type="button" onClick={() => {
                      try {
                        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
                        mapRef.current.flyToPoint({ lat: hotspot.lat, lng: hotspot.lng });
                      } catch (error) {
                        console.error("Nie udało się przelecieć do hotspotu:", error);
                        setLayerError(error instanceof Error ? error.message : "Nie udało się przelecieć do hotspotu.");
                      }
                    }} className="rounded-xl border border-emerald-400/40 bg-slate-900/80 p-4 text-left hover:bg-emerald-950/80">
                      <span className="block font-semibold text-emerald-300">{hotspot.name} →</span><span className="mt-1 block text-sm text-slate-300">{hotspot.detail}</span>
                    </button>)}
                  </div>
                </section>}
                {currentLayer.layer.deepDiveLinks.length > 0 && <section>
                  <h2 className="mb-4 text-xl font-semibold">Zanurz się głębiej</h2>
                  <div className="flex flex-wrap gap-3">
                    {currentLayer.layer.deepDiveLinks.map((link, index) => <button key={index} type="button" disabled={layerBusy} onClick={() => {
                      const trail = [...intentTrailRef.current, link.label].slice(-5);
                      intentTrailRef.current = trail;
                      setIntentTrail(trail);
                      void openLayer(link.topic, currentLayer.target, trail, currentLayer);
                    }} className="ruby-bottle-link rounded-full px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{link.label} →</button>)}
                  </div>
                </section>}
                {currentLayer.layer.externalSources.length > 0 && <section>
                  <h2 className="mb-4 text-xl font-semibold">Źródła zewnętrzne</h2>
                  <div className="flex flex-wrap gap-4">
                    {currentLayer.layer.externalSources.map((source, index) => <a key={index} href={source.url} target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline hover:text-cyan-100">{source.label} ↗</a>)}
                  </div>
                </section>}
              </div>
            )}
          </div>
      </section>

        <div className="pointer-events-none fixed left-1/2 top-1/2 z-40 w-[min(90vw,520px)] -translate-x-1/2 -translate-y-1/2">
          <div
            className="bottle-crystal-lens pointer-events-auto relative flex max-h-[50dvh] min-h-[68px] w-full flex-col overflow-hidden rounded-[10px] text-[13px] leading-[1.4] font-medium"
          >
            {(intentResult || intentBusy || intentNotice) && (
              <div className="relative z-10 max-h-[calc(50dvh-68px)] space-y-3 overflow-y-auto px-4 pb-4 pt-4">
                {intentBusy && <p role="status" className="text-emerald-100">Zderzacz analizuje intencję…</p>}
                {intentNotice && <p role="alert" className="text-rose-100">{intentNotice}</p>}
                {intentResult && <>
                  <p className="text-emerald-50">{intentResult.shortVerdict}</p>
                  <div className="flex flex-wrap gap-2 pt-2">
                    {intentResult.rubyLinks.slice(0, 4).map((link, index) => <button
                      key={`${link.label}-${index}`}
                      type="button"
                      disabled={layerBusy || intentBusy}
                      className="ruby-bottle-link inline-flex min-h-8 max-w-full items-center rounded-full px-3 py-1.5 text-left text-xs transition-transform active:scale-95 disabled:opacity-50"
                      onClick={() => void handleRubyLinkClick(link.label, link.action, link.topic)}
                    >{link.label}</button>)}
                  </div>
                </>}
              </div>
            )}
            <form id="bottle-ai-form" className="relative z-20 flex min-w-0 items-center gap-1 border-t border-emerald-100/15 px-2 py-1" onSubmit={submitQuery}>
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
