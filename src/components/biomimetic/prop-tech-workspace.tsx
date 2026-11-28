"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { BiomimeticPropertyMap, type MapPlace, type MapPoint, type PropertyMapHandle } from "./biomimetic-property-map";
import type { PropertyDetailData } from "./biomimetic-property-detail";
import { predictSuffix } from "./crystal-prediction";
import type { GeoIntelligence } from "@/app/api/geo/intelligence/route";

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
type RubyAction = "place" | "route" | "orbit" | "area" | "website" | "call";
type RubyPayload = {
  point?: MapPoint;
  place?: MapPlace;
  url?: string | null;
  phone?: string | null;
};
type LensPiece = {
  text: string;
  action?: RubyAction;
  payload?: RubyPayload;
};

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

function useTypewriter(pieces: LensPiece[]) {
  const key = pieces.map((piece) => JSON.stringify({
    action: piece.action ?? "text",
    text: piece.text,
    point: piece.payload?.point,
    place: piece.payload?.place?.name,
    url: piece.payload?.url,
    phone: piece.payload?.phone,
  })).join("");
  const length = pieces.reduce((total, piece) => total + piece.text.length, 0);
  const [typed, setTyped] = useState(0);

  useEffect(() => {
    if (!length) {
      setTyped(0);
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTyped(length);
      return;
    }

    let current = 0;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    setTyped(0);
    const tick = () => {
      current += 1;
      setTyped(current);
      if (current < length) timeout = setTimeout(tick, 12 + (current % 5));
    };
    timeout = setTimeout(tick, 12);
    return () => {
      if (timeout) clearTimeout(timeout);
    };
  }, [key, length]);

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
  const [approximate, setApproximate] = useState(false);
  const [place, setPlace] = useState<MapPlace | null>(null);
  const [analysis, setAnalysis] = useState<GeoIntelligence | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [activeAction, setActiveAction] = useState<RubyAction | null>(null);

  useEffect(() => () => {
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
  }, []);

  async function scanPoint(selected: MapPoint, isApproximate: boolean, selectedPlace: MapPlace | null = null) {
    const request = ++scanRequest.current;
    setPoint(selected);
    setApproximate(isApproximate);
    setPlace(selectedPlace);
    setAnalysis(null);
    setScanBusy(true);
    setMapError(null);
    setMessage(null);

    const [intelligence, nearest] = await Promise.allSettled([
      (async () => {
        const response = await fetch("/api/geo/intelligence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selected),
        });
        if (!response.ok) throw new Error(`Analiza punktu: HTTP ${response.status}`);
        return await response.json() as GeoIntelligence;
      })(),
      selectedPlace
        ? Promise.resolve(selectedPlace)
        : mapRef.current?.searchNearest(selected) ?? Promise.reject(new Error("Mapa 3D nie jest dostępna.")),
    ]);
    if (request !== scanRequest.current) return;

    if (intelligence.status === "fulfilled") setAnalysis(intelligence.value);
    else {
      console.error("Nie udało się przeanalizować punktu:", intelligence.reason);
      setMapError("Nie udało się odczytać parametrów terenu.");
    }
    if (nearest.status === "fulfilled" && !selectedPlace) setPlace(nearest.value);
    else if (nearest.status === "rejected") {
      console.error("Nie udało się wyszukać miejsca:", nearest.reason);
      setMapError("Nie udało się odczytać miejsca. Parametry terenu będą nadal dostępne.");
    }
    setScanBusy(false);
  }

  function handleRubyLinkClick(action: RubyAction, payload: RubyPayload = {}) {
    setActiveAction(action);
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
    console.info("Akcja ruby-bottle-link:", action, payload);
  }

  const lensPieces = useMemo<LensPiece[]>(() => {
    if (!point && !place && !scanBusy) return message ? [{ text: message }] : [];
    const pieces: LensPiece[] = [];
    const selectedPoint = point ?? place?.location ?? undefined;
    if (scanBusy && !place) pieces.push({ text: "Skanowanie geoprzestrzenne…" });
    if (place) {
      pieces.push({ text: place.name, action: "place", payload: { place, point: selectedPoint } }, { text: "\n" });
      pieces.push({
        text: [place.category || "Miejsce", place.rating != null ? `★ ${place.rating}` : null].filter(Boolean).join(" · "),
      });
      if (place.ratingCount != null) pieces.push({ text: ` · ${place.ratingCount} ocen` });
      if (place.address) pieces.push({ text: `\n${place.address}` });
    } else if (selectedPoint && !scanBusy) {
      pieces.push({ text: `Punkt ${selectedPoint.lat.toFixed(6)}, ${selectedPoint.lng.toFixed(6)}` });
    }
    if (scanBusy && place) pieces.push({ text: "\nOdczyt parametrów…" });
    if (analysis) {
      pieces.push({ text: `\nWysokość: ${analysis.elevation != null ? `${analysis.elevation.toFixed(0)} m n.p.m.` : "brak danych"}` });
      pieces.push({
        text: `\nPogoda: ${analysis.weather ? [analysis.weather.temperature != null ? `${analysis.weather.temperature}°C` : null, analysis.weather.conditions].filter(Boolean).join(", ") || "brak danych" : "brak danych"}`,
      });
      pieces.push({
        text: `\nPowietrze: ${analysis.airQuality ? [analysis.airQuality.aqiDisplay, analysis.airQuality.category].filter(Boolean).join(" · ") || "brak danych" : "brak danych"}`,
      });
      pieces.push({
        text: `\nSłońce: ${analysis.solar?.maxSunshineHoursPerYear != null ? `${Math.round(analysis.solar.maxSunshineHoursPerYear)} godz./rok` : "brak danych"}`,
      });
    }
    if (place?.hours.length) pieces.push({ text: `\nDziś i w tygodniu: ${place.hours.join(" · ")}` });
    if (mapError) pieces.push({ text: `\n${mapError}` });
    if (selectedPoint) {
      pieces.push({ text: "\n" });
      pieces.push({ text: "Trasa", action: "route", payload: { point: selectedPoint, place: place ?? undefined } }, { text: " " });
      pieces.push({ text: "Przelot 360°", action: "orbit", payload: { point: selectedPoint, place: place ?? undefined } }, { text: " " });
      pieces.push({ text: "Okolica", action: "area", payload: { point: selectedPoint, place: place ?? undefined } });
    }
    const website = companyWebsite(place?.website ?? null);
    if (website) pieces.push({ text: " ", }, { text: "Strona", action: "website", payload: { url: website, place: place ?? undefined } });
    if (place?.phone) pieces.push({ text: " ", }, { text: "Zadzwoń", action: "call", payload: { phone: place.phone, place } });
    if (approximate) pieces.push({ text: "\nOdczyt wykonano względem środka lupy." });
    if (message) pieces.push({ text: `\n${message}` });
    return pieces;
  }, [analysis, approximate, mapError, message, place, point, scanBusy]);
  const { typed, complete } = useTypewriter(lensPieces);

  useEffect(() => {
    const surface = bottleScrollRef.current;
    if (!surface) return;
    surface.scrollTo({
      top: surface.scrollHeight,
      behavior: "auto",
    });
  }, [typed]);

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
        onClick={() => handleRubyLinkClick(piece.action!, piece.payload)}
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
        onLiveScan={(next) => { void scanPoint(next, true); }}
        onPlaceLoading={() => {
          scanRequest.current++;
          setPoint(null);
          setPlace(null);
          setAnalysis(null);
          setScanBusy(true);
          setMessage(null);
          setMapError(null);
        }}
        onPlace={(next) => {
          const selected = next.location ?? mapRef.current?.getCenter() ?? { lat: 0, lng: 0 };
          void scanPoint(selected, false, next);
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
            <div className="bottle-scroll-curvature-mask relative z-10 h-full w-full">
              <div ref={bottleScrollRef} className="bottle-scroll-surface h-full w-full overflow-y-auto overscroll-contain whitespace-pre-wrap px-[8px] pb-[25px] pt-[5px] pr-6">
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
