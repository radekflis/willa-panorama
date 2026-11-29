"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BiomimeticPropertyMap,
  type MapPlace,
  type MapPoint,
  type MapScanTarget,
  type PropertyMapHandle,
} from "./biomimetic-property-map";
import type { PropertyDetailData } from "./biomimetic-property-detail";
import { predictSuffix } from "./crystal-prediction";
import type { GeoIntelligence } from "@/app/api/geo/intelligence/route";
import type { GeoVerdict, GeoVerdictScale } from "@/app/api/geo/verdict/route";
import type { GeoLayer } from "@/lib/geo-layer";
import type { ScienceSources } from "@/lib/geo-science";

export interface WorkspaceProperty extends PropertyDetailData {
  priceNumeric: number;
  priceShort: string;
  imageUrl: string;
  lat: number;
  lng: number;
}

const LENS_BUBBLES = [
  [24, 10, 0.6], [79, 17, 0.5], [142, 8, 0.7],
  [206, 16, 0.5], [265, 9, 0.6], [319, 18, 0.5],
  [18, 72, 0.5], [54, 94, 0.7], [126, 89, 0.5],
  [231, 98, 0.6], [291, 82, 0.5], [331, 91, 0.6],
] as const;

type Intent = "sell" | "buy" | "area" | "unknown";
type RubyAction = "place" | "route" | "orbit" | "area" | "website" | "call" | "fly" | "ask" | "layer";
type RubyPayload = {
  point?: MapPoint;
  target?: MapScanTarget;
  place?: MapPlace;
  parameter?: string;
  url?: string | null;
  phone?: string | null;
};
type LensPiece = {
  text: string;
  action?: RubyAction;
  payload?: RubyPayload;
};
type LayerFrame = { layer: GeoLayer; target: MapScanTarget; trail: string[]; sources?: ScienceSources };

const METRIC_ACCENTS = {
  emerald: "border-emerald-400/40 text-emerald-300",
  amber: "border-amber-400/40 text-amber-300",
  rose: "border-rose-400/40 text-rose-300",
  cyan: "border-cyan-400/40 text-cyan-300",
};

function verdictCacheKey(target: MapScanTarget, intentTrail: string[]): string {
  const scale: GeoVerdictScale = target.range > 150_000 ? "MACRO"
    : target.range >= 15_000 ? "REGIONAL"
      : target.range >= 1_500 ? "LOCAL" : "MICRO";
  return `${target.lat}_${target.lng}_${target.range}_${scale}_${JSON.stringify(intentTrail)}`;
}

function localIntent(text: string): Intent {
  const value = text.toLocaleLowerCase("pl");
  if (/sprzeda|sprzedaj|sprzedam/.test(value)) return "sell";
  if (/kup|szukam/.test(value)) return "buy";
  if (/okolic|otoczeni/.test(value)) return "area";
  return "unknown";
}

function companyWebsite(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol) ||
      (/(^|\.)google\.[a-z.]+$/.test(host) && (host.startsWith("maps.") || /^\/maps(?:\/|$)/i.test(url.pathname))) ||
      host === "maps.app.goo.gl" || host === "goo.gl") return null;
    return url.href;
  } catch {
    return null;
  }
}

function parseRichText(value: string, target?: MapScanTarget, place?: MapPlace | null): LensPiece[] {
  const pieces: LensPiece[] = [];
  const token = /\[\[([\s\S]*?)(\]\]|$)/gu;
  let cursor = 0;
  for (const match of value.matchAll(token)) {
    const index = match.index ?? 0;
    if (index > cursor) pieces.push({ text: value.slice(cursor, index) });
    const [label, action, parameter, ...extra] = match[1].split("|");
    const text = label.replace(/[\[\]]/gu, "").trim();
    if (match[2] && text && parameter?.trim() && extra.length === 0 &&
      (action === "fly" || action === "ask" || action === "orbit" || action === "route" || action === "layer")) {
      pieces.push({
        text,
        action,
        payload: { target, point: target, place: place ?? undefined, parameter: parameter.trim() },
      });
    } else if (text) {
      pieces.push({ text });
    }
    cursor = index + match[0].length;
  }
  if (cursor < value.length) pieces.push({ text: value.slice(cursor) });
  return pieces;
}

function useTypewriter(pieces: LensPiece[]) {
  const key = pieces.map((piece) => JSON.stringify({
    action: piece.action ?? "text",
    text: piece.text,
    point: piece.payload?.point,
    place: piece.payload?.place?.name,
    parameter: piece.payload?.parameter,
    url: piece.payload?.url,
    phone: piece.payload?.phone,
  })).join("");
  const length = pieces.reduce((total, piece) => total + piece.text.length, 0);
  const [progress, setProgress] = useState({ key: "", typed: 0 });

  useEffect(() => {
    if (!length) {
      setProgress({ key, typed: 0 });
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setProgress({ key, typed: length });
      return;
    }

    let current = 0;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    setProgress({ key, typed: 0 });
    const tick = () => {
      current += 1;
      setProgress({ key, typed: current });
      if (current < length) timeout = setTimeout(tick, 12 + (current % 5));
    };
    timeout = setTimeout(tick, 12);
    return () => {
      if (timeout) clearTimeout(timeout);
    };
  }, [key, length]);

  const typed = progress.key === key ? progress.typed : 0;
  return {
    typed,
    complete: typed >= length,
  };
}

export function PropTechWorkspace(_props: { properties: WorkspaceProperty[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const bottleScrollRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<PropertyMapHandle>(null);
  const scanRequest = useRef(0);
  const verdictRequest = useRef<AbortController | null>(null);
  const layerRequest = useRef<AbortController | null>(null);
  const verdictTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intentTrailRef = useRef<string[]>([]);
  const verdictCache = useRef(new Map<string, GeoVerdict>());
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [query, setQuery] = useState("");
  const [scrollLeft, setScrollLeft] = useState(0);
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const [caretPosition, setCaretPosition] = useState(0);
  const [typing, setTyping] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [point, setPoint] = useState<MapPoint | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<MapScanTarget | null>(null);
  const [approximate, setApproximate] = useState(false);
  const [place, setPlace] = useState<MapPlace | null>(null);
  const [analysis, setAnalysis] = useState<GeoIntelligence | null>(null);
  const [verdict, setVerdict] = useState<GeoVerdict | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [verdictBusy, setVerdictBusy] = useState(false);
  const [activeAction, setActiveAction] = useState<RubyAction | null>(null);
  const [intentTrail, setIntentTrail] = useState<string[]>([]);
  const [layerOpen, setLayerOpen] = useState(false);
  const [layers, setLayers] = useState<LayerFrame[]>([]);
  const [layerBusy, setLayerBusy] = useState(false);
  const [layerError, setLayerError] = useState<string | null>(null);
  const currentLayer = layers[layers.length - 1];

  useEffect(() => () => {
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    if (verdictTimer.current) clearTimeout(verdictTimer.current);
    verdictRequest.current?.abort();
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
    const sources = parent?.sources ?? verdict?.scienceSources;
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

  function cancelVerdict() {
    verdictRequest.current?.abort();
    verdictRequest.current = null;
    if (verdictTimer.current) clearTimeout(verdictTimer.current);
    verdictTimer.current = null;
  }

  async function scanPoint(selected: MapScanTarget, isApproximate: boolean, selectedPlace: MapPlace | null = null) {
    cancelVerdict();
    const request = ++scanRequest.current;
    const selectedPoint = { lat: selected.lat, lng: selected.lng };
    const trail = intentTrailRef.current;
    const cacheKey = verdictCacheKey(selected, trail);
    const cachedVerdict = verdictCache.current.get(cacheKey);
    setSelectedTarget(selected);
    setPoint(selectedPoint);
    setApproximate(isApproximate);
    setPlace(selectedPlace);
    setAnalysis(null);
    setVerdict(cachedVerdict ?? null);
    setScanBusy(!cachedVerdict);
    setVerdictBusy(false);
    setMapError(null);
    setMessage(null);
    if (cachedVerdict) return;

    const [intelligence, nearest] = await Promise.allSettled([
      (async () => {
        const response = await fetch("/api/geo/intelligence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selectedPoint),
        });
        if (!response.ok) throw new Error(`Analiza punktu: HTTP ${response.status}`);
        return await response.json() as GeoIntelligence;
      })(),
      selectedPlace
        ? Promise.resolve(selectedPlace)
        : mapRef.current?.searchNearest(selectedPoint) ?? Promise.reject(new Error("Mapa 3D nie jest dostępna.")),
    ]);
    if (request !== scanRequest.current) return;

    const terrain = intelligence.status === "fulfilled" ? intelligence.value : null;
    const nearestPlace = nearest.status === "fulfilled" ? nearest.value ?? selectedPlace : selectedPlace;
    if (terrain) setAnalysis(terrain);
    else if (intelligence.status === "rejected") {
      console.error("Nie udało się przeanalizować punktu:", intelligence.reason);
      setMapError("Nie udało się odczytać parametrów terenu.");
    }
    if (nearestPlace && !selectedPlace) setPlace(nearestPlace);
    else if (nearest.status === "rejected") {
      console.error("Nie udało się wyszukać miejsca:", nearest.reason);
      setMapError("Nie udało się odczytać miejsca. Parametry terenu będą nadal dostępne.");
    }
    setScanBusy(false);

    const controller = new AbortController();
    verdictRequest.current = controller;
    setVerdictBusy(true);
    const weather = terrain?.weather
      ? [terrain.weather.temperature != null ? `${terrain.weather.temperature}°C` : null, terrain.weather.conditions]
        .filter(Boolean).join(", ") || undefined
      : undefined;
    const parsedAqi = terrain?.airQuality?.aqiDisplay != null ? Number(terrain.airQuality.aqiDisplay) : undefined;
    try {
      const response = await fetch("/api/geo/verdict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          ...selected,
          intentTrail: trail,
          nearestPlace: nearestPlace ? {
            name: nearestPlace.name,
            type: nearestPlace.category ?? undefined,
            rating: nearestPlace.rating ?? undefined,
            address: nearestPlace.address ?? undefined,
          } : null,
          intelligence: {
            elevation: terrain?.elevation ?? undefined,
            weather,
            aqi: parsedAqi != null && Number.isFinite(parsedAqi) ? parsedAqi : undefined,
            sunshineHours: terrain?.solar?.maxSunshineHoursPerYear ?? undefined,
          },
        }),
      });
      if (!response.ok) throw new Error(`Werdykt geograficzny: HTTP ${response.status}`);
      const next = await response.json() as GeoVerdict;
      if (request !== scanRequest.current || controller.signal.aborted) return;
      if (next.source === "gemini") verdictCache.current.set(cacheKey, next);
      setVerdict(next);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Nie udało się odczytać werdyktu:", error);
      setMapError("Nie udało się wygenerować konkretnego werdyktu tego miejsca.");
    } finally {
      if (verdictRequest.current === controller) verdictRequest.current = null;
      if (request === scanRequest.current) setVerdictBusy(false);
    }
  }

  function queueLiveScan(target: MapScanTarget) {
    scanRequest.current++;
    cancelVerdict();
    setSelectedTarget(target);
    setPoint({ lat: target.lat, lng: target.lng });
    setPlace(null);
    setAnalysis(null);
    setVerdict(null);
    setScanBusy(true);
    setVerdictBusy(false);
    verdictTimer.current = setTimeout(() => {
      verdictTimer.current = null;
      void scanPoint(target, true);
    }, 1200);
  }

  async function handleRubyLinkClick(label: string, action: RubyAction, payload: RubyPayload = {}) {
    const nextTrail = [...intentTrailRef.current, label].slice(-5);
    intentTrailRef.current = nextTrail;
    setIntentTrail(nextTrail);
    setActiveAction(action);
    if (action === "layer" && payload.parameter) {
      const target = payload.target ?? selectedTarget;
      if (!target) {
        setMapError("Najpierw wybierz punkt na mapie.");
        return;
      }
      void openLayer(payload.parameter, target, nextTrail);
      return;
    }
    if (action !== "fly" && action !== "ask" && selectedTarget) {
      void scanPoint(selectedTarget, approximate, place);
    }
    if (action === "fly" && payload.parameter) {
      try {
        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
        setMapError(null);
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(payload.parameter)}`);
        if (!response.ok) throw new Error(`Wyszukiwanie miejsca: HTTP ${response.status}`);
        const results: Array<{ lat: string; lon: string }> = await response.json();
        const result = results[0];
        if (!result) throw new Error(`Nie znaleziono miejsca: ${payload.parameter}`);
        const lat = Number(result.lat);
        const lng = Number(result.lon);
        if (!result.lat || !result.lon || !Number.isFinite(lat) || !Number.isFinite(lng) ||
          lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          throw new Error("Wyszukiwanie miejsca zwróciło nieprawidłowe współrzędne.");
        }
        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
        mapRef.current.flyToPoint({ lat, lng });
      } catch (error) {
        console.error("Nie udało się przelecieć do miejsca:", error);
        setMapError(error instanceof Error ? error.message : "Nie udało się znaleźć wskazanego miejsca.");
      }
      return;
    }
    if (action === "ask" && payload.parameter) {
      if (!selectedTarget) {
        setMapError("Najpierw wybierz punkt na mapie.");
        return;
      }
      cancelVerdict();
      const request = ++scanRequest.current;
      const controller = new AbortController();
      verdictRequest.current = controller;
      setVerdictBusy(true);
      setVerdict(null);
      setMapError(null);
      const parsedAqi = analysis?.airQuality?.aqiDisplay == null
        ? undefined
        : Number(analysis.airQuality.aqiDisplay);
      try {
        const response = await fetch("/api/geo/verdict", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            ...selectedTarget,
            intentTrail: nextTrail,
            customQuestion: payload.parameter,
            nearestPlace: place ? {
              name: place.name,
              type: place.category ?? undefined,
              rating: place.rating ?? undefined,
              address: place.address ?? undefined,
            } : null,
            intelligence: {
              elevation: analysis?.elevation ?? undefined,
              weather: analysis?.weather
                ? [analysis.weather.temperature != null ? `${analysis.weather.temperature}°C` : null, analysis.weather.conditions]
                  .filter(Boolean).join(", ") || undefined
                : undefined,
              aqi: parsedAqi != null && Number.isFinite(parsedAqi) ? parsedAqi : undefined,
              sunshineHours: analysis?.solar?.maxSunshineHoursPerYear ?? undefined,
            },
          }),
        });
        if (!response.ok) throw new Error(`Odczyt pogłębiony: HTTP ${response.status}`);
        const next = await response.json() as GeoVerdict;
        if (request === scanRequest.current && !controller.signal.aborted) setVerdict(next);
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("Nie udało się uzyskać pogłębionego odczytu:", error);
          setMapError("Nie udało się wygenerować pogłębionego odczytu.");
        }
      } finally {
        if (verdictRequest.current === controller) verdictRequest.current = null;
        if (request === scanRequest.current) setVerdictBusy(false);
      }
      return;
    }
    if (action === "orbit" && payload.point) {
      try {
        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
        mapRef.current.orbit(payload.point);
      } catch (error) {
        console.error("Nie udało się uruchomić przelotu:", error);
        setMapError("Nie udało się uruchomić przelotu 360°.");
      }
      return;
    }
    if (action === "route" && payload.point) {
      try {
        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
        if (!navigator.geolocation) throw new Error("Geolokalizacja nie jest dostępna w tej przeglądarce.");
        const origin = await new Promise<MapPoint>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(
            ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
            (error) => reject(new Error(error.message || "Nie udało się ustalić Twojej lokalizacji.")),
            { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
          );
        });
        const response = await fetch("/api/geo/route", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ origin, destination: payload.point, mode: "DRIVE" }),
        });
        if (!response.ok) throw new Error(`Wyznaczanie trasy: HTTP ${response.status}`);
        const result: { distanceMeters: number; durationSeconds: number; encodedPolyline: string } = await response.json();
        await mapRef.current.drawRoute(result.encodedPolyline);
        const distance = result.distanceMeters >= 1000
          ? `${(result.distanceMeters / 1000).toFixed(1)} km`
          : `${Math.round(result.distanceMeters)} m`;
        setMessage(`Trasa samochodowa: ${distance}, około ${Math.round(result.durationSeconds / 60)} min.`);
      } catch (error) {
        console.error("Nie udało się wyznaczyć trasy:", error);
        setMapError(error instanceof Error ? error.message : "Nie udało się wyznaczyć trasy.");
      }
      return;
    }
    console.info("Akcja ruby-bottle-link:", action, payload);
  }

  const lensPieces = useMemo<LensPiece[]>(() => {
    if (!point && !place && !scanBusy && !verdictBusy && !mapError) return message ? [{ text: message }] : [];
    const pieces: LensPiece[] = [];
    const selectedPoint = point ?? place?.location ?? undefined;
    if (scanBusy || verdictBusy) {
      pieces.push({ text: "Skanowanie terenu..." });
    } else if (verdict) {
      pieces.push(...parseRichText(verdict.richText, selectedTarget ?? undefined, place));
      pieces.push({ text: "\n" });
    } else if (place) {
      pieces.push({ text: place.name, action: "place", payload: { place, point: selectedPoint } }, { text: "\n" });
      pieces.push({
        text: [place.category || "Miejsce", place.rating != null ? `★ ${place.rating}` : null].filter(Boolean).join(" · "),
      });
      if (place.ratingCount != null) pieces.push({ text: ` · ${place.ratingCount} ocen` });
      if (place.address) pieces.push({ text: `\n${place.address}` });
    } else if (selectedPoint) {
      pieces.push({ text: "Wybrane miejsce" });
    }
    if (place?.hours.length && !verdict && !scanBusy && !verdictBusy) pieces.push({ text: `\nDziś i w tygodniu: ${place.hours.join(" · ")}` });
    if (mapError) pieces.push({ text: `\n${mapError}` });
    const website = !verdict && !scanBusy && !verdictBusy ? companyWebsite(place?.website ?? null) : null;
    if (website) pieces.push({ text: " ", }, { text: "Strona", action: "website", payload: { url: website, place: place ?? undefined } });
    if (place?.phone && !verdict && !scanBusy && !verdictBusy) pieces.push({ text: " ", }, { text: "Zadzwoń", action: "call", payload: { phone: place.phone, place } });
    if (approximate && !verdict && !scanBusy && !verdictBusy) pieces.push({ text: "\nOdczyt wykonano względem środka lupy." });
    if (message) pieces.push({ text: `\n${message}` });
    return pieces;
  }, [approximate, mapError, message, place, point, scanBusy, selectedTarget, verdict, verdictBusy]);
  const { typed, complete } = useTypewriter(lensPieces);

  useEffect(() => {
    const surface = bottleScrollRef.current;
    if (!surface || verdict) return;
    surface.scrollTo({
      top: surface.scrollHeight,
      behavior: "auto",
    });
  }, [typed, verdict]);

  useEffect(() => {
    if (verdict) bottleScrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [verdict, minimized]);

  const ghost = caretAtEnd ? predictSuffix(query) : "";

  function markTyping() {
    setTyping(true);
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    typingTimeout.current = setTimeout(() => setTyping(false), 700);
  }

  function setText(value: string) {
    setQuery(value);
    setCaretAtEnd(true);
    setCaretPosition(value.length);
    markTyping();
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(value.length, value.length);
      setScrollLeft(inputRef.current?.scrollLeft ?? 0);
    });
  }

  async function submitQuery(event: React.FormEvent) {
    event.preventDefault();
    if (!query.trim() || busy) return;
    setMessage(null);
    let intent = localIntent(query);
    if (intent === "unknown") {
      setBusy(true);
      try {
        const response = await fetch("/api/ai/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: query }),
          signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) throw new Error(`Intent API: HTTP ${response.status}`);
        const result: { intent?: Intent } = await response.json();
        if (result.intent) intent = result.intent;
      } catch (error) {
        console.warn("Interpretacja AI niedostępna, użyto lokalnej:", error);
      } finally {
        setBusy(false);
      }
    }
    setMessage(intent === "unknown"
      ? "Nie rozpoznano intencji. Napisz, czy chcesz sprzedać, kupić lub sprawdzić okolicę."
      : "Obsługa tego zapytania zostanie podłączona w kolejnym etapie.");
  }

  let remaining = typed;
  const typedPieces = lensPieces.map((piece, index) => {
    const visible = piece.text.slice(0, Math.max(0, remaining));
    remaining -= visible.length;
    if (!visible) return null;
    if (!piece.action) return <React.Fragment key={index}>{visible}</React.Fragment>;
    return (
      <button
        key={index}
        type="button"
        className="ruby-bottle-link inline-flex items-center px-2 py-[1px] mx-0.5 rounded-[999px] align-baseline cursor-pointer transition-transform active:scale-95 text-[11px] font-medium text-[#ffffff] leading-tight"
        onClick={() => handleRubyLinkClick(piece.text, piece.action!, piece.payload)}
      >
        {visible}
      </button>
    );
  });

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-neutral-900">
      <BiomimeticPropertyMap
        ref={mapRef}
        onMapError={(error) => {
          setMapError(error);
          if (error) setScanBusy(false);
        }}
        onPoint={(next, isApproximate) => { void scanPoint(next, isApproximate); }}
        onLiveScan={queueLiveScan}
        onPlaceLoading={() => {
          scanRequest.current++;
          cancelVerdict();
          setPoint(null);
          setPlace(null);
          setAnalysis(null);
          setVerdict(null);
          setScanBusy(true);
          setVerdictBusy(false);
          setMessage(null);
          setMapError(null);
        }}
        onPlace={(next, target) => {
          void scanPoint(target, false, next);
        }}
      />

      {layerOpen && (
        <section aria-label="Warstwa danych" className="fixed inset-0 z-20 overflow-y-auto bg-slate-950/75 text-slate-100 backdrop-blur-md">
          <div className="mx-auto max-w-6xl px-4 pb-12 pt-40 sm:px-8">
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
      )}

      {minimized ? (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2">
          <button ref={restoreRef} type="button" onClick={() => {
            setMinimized(false);
            requestAnimationFrame(() => inputRef.current?.focus());
          }} className="crystal-chip pointer-events-auto px-4 py-2 text-sm font-semibold" aria-label="Przywróć okno AI">AI +</button>
        </div>
      ) : (
        <div className={`pointer-events-none fixed left-1/2 z-40 w-[86vw] max-w-[345px] -translate-x-1/2 ${layerOpen ? "top-4" : "top-1/2 -translate-y-1/2"}`}>
          <div
            className="bottle-crystal-lens font-scifi pointer-events-auto relative h-[108px] w-full overflow-hidden rounded-[10px] text-[12px] leading-[1.35] font-medium"
            data-active-ruby-action={activeAction ?? undefined}
          >
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" opacity="0.45" preserveAspectRatio="none" viewBox="0 0 345 108">
              {LENS_BUBBLES.map(([x, y, radius]) => <g key={`${x}-${y}`}>
                <circle cx={x} cy={y} r={radius} fill="rgba(3, 18, 2, 0.12)" stroke="rgba(2, 24, 2, 0.72)" strokeWidth="0.35" />
              </g>)}
            </svg>
            <button type="button" onClick={() => {
              setScrollLeft(0);
              setMinimized(true);
              requestAnimationFrame(() => restoreRef.current?.focus());
            }} aria-label="Minimalizuj okno AI" className="absolute right-0 top-0 z-20 px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-white">−</button>
            {intentTrail.length > 0 && (
              <button type="button" onClick={() => {
                intentTrailRef.current = [];
                setIntentTrail([]);
              }} className="absolute right-6 top-0 z-20 px-1 py-1.5 text-[10px] opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-white">
                Reset śladu
              </button>
            )}
            <div className="bottle-scroll-curvature-mask relative z-10 h-full w-full">
              <div ref={bottleScrollRef} className={`bottle-scroll-surface h-full w-full overflow-y-auto overscroll-contain whitespace-pre-wrap px-[8px] pb-[25px] pt-[5px] ${intentTrail.length > 0 ? "pr-20" : "pr-6"}`}>
                {typedPieces}
                <span aria-hidden="true" className="bottle-laser-spark" />
              </div>
            </div>
            <form id="bottle-ai-form" className="absolute bottom-0 left-[8px] right-7 z-20" onSubmit={submitQuery}>
              <div className="relative min-w-0 overflow-hidden">
                <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre py-0">
                  <div style={{ transform: `translateX(-${scrollLeft}px)` }}>
                    <span className="text-transparent" style={{ textShadow: "none" }}>{query.slice(0, caretPosition)}</span>
                    {typing && <span className="bottle-laser-spark" />}
                    <span className="text-transparent" style={{ textShadow: "none" }}>{query.slice(caretPosition)}</span>
                    <span className="opacity-60">{ghost}</span>
                  </div>
                </div>
                <input
                  ref={inputRef}
                  aria-label="Zapytaj AI o nieruchomość"
                  autoComplete="off"
                  maxLength={1000}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setCaretAtEnd(event.target.selectionStart === event.target.value.length);
                    setCaretPosition(event.target.selectionStart ?? event.target.value.length);
                    markTyping();
                  }}
                  onSelect={(event) => {
                    setCaretAtEnd(event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length);
                    setCaretPosition(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                  }}
                  onBlur={() => setTyping(false)}
                  onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)}
                  onKeyDown={(event) => {
                    if (ghost && (event.key === "Tab" || event.key === "ArrowRight")) {
                      event.preventDefault();
                      setText(`${query}${ghost} `);
                    }
                  }}
                  placeholder={complete ? "Jak możemy Ci pomóc?" : "Skanowanie…"}
                  className="relative w-full bg-transparent py-0 text-inherit outline-none"
                />
              </div>
            </form>
            <button type="submit" form="bottle-ai-form" disabled={busy || !query.trim()} className="absolute bottom-0 right-0 z-20 px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">
              {busy ? "…" : "Go"}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
