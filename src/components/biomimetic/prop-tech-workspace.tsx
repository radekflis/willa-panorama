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
type RubyAction = "place" | "route" | "orbit" | "area" | "website" | "call" | "fly" | "ask";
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

function verdictCacheKey(target: MapScanTarget, intentTrail: string[]): string {
  const scale: GeoVerdictScale = target.range > 150_000 ? "MACRO"
    : target.range >= 15_000 ? "REGIONAL"
      : target.range >= 1_500 ? "LOCAL" : "MICRO";
  return `${target.lat.toFixed(2)}_${target.lng.toFixed(2)}_${scale}_${intentTrail.join(",")}`;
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
      (action === "fly" || action === "ask" || action === "orbit" || action === "route")) {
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

  useEffect(() => () => {
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    if (verdictTimer.current) clearTimeout(verdictTimer.current);
    verdictRequest.current?.abort();
  }, []);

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

      {minimized ? (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-20 -translate-x-1/2">
          <button ref={restoreRef} type="button" onClick={() => {
            setMinimized(false);
            requestAnimationFrame(() => inputRef.current?.focus());
          }} className="crystal-chip pointer-events-auto px-4 py-2 text-sm font-semibold" aria-label="Przywróć okno AI">AI +</button>
        </div>
      ) : (
        <div className="pointer-events-none fixed left-1/2 top-1/2 z-20 w-[86vw] max-w-[345px] -translate-x-1/2 -translate-y-1/2">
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
