"use client";

import React, { useEffect, useRef, useState } from "react";
import { BiomimeticPropertyMap, type MapPlace, type MapPoint, type NearbyPlace, type PropertyMapHandle } from "./biomimetic-property-map";
import type { PropertyDetailData } from "./biomimetic-property-detail";
import { predictSuffix } from "./crystal-prediction";
import type { GeoIntelligence } from "@/app/api/geo/intelligence/route";
import type { RouteMode, RouteResult } from "@/app/api/geo/route/route";

export interface WorkspaceProperty extends PropertyDetailData {
  priceNumeric: number;
  priceShort: string;
  imageUrl: string;
  lat: number;
  lng: number;
}

const TYPES = ["dom", "mieszkanie", "działkę", "apartament"];
const LOCATIONS = ["w województwie pomorskim", "w dolnośląskim", "w mazowieckim", "nad jeziorem", "w górach"];
const ROUTE_MODES: Array<{ value: RouteMode; label: string }> = [
  { value: "DRIVE", label: "Auto" },
  { value: "WALK", label: "Pieszo" },
  { value: "BICYCLE", label: "Rower" },
];

type Intent = "sell" | "buy" | "area" | "unknown";
type RouteEndpoint =
  | { kind: "current"; label: string }
  | { kind: "point"; label: string; point: MapPoint }
  | { kind: "address"; label: string };

const CURRENT_LOCATION: RouteEndpoint = { kind: "current", label: "Moja lokalizacja" };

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

function distanceKm(origin: MapPoint, destination: MapPoint): number {
  const radians = Math.PI / 180;
  const lat = (destination.lat - origin.lat) * radians;
  const lng = (destination.lng - origin.lng) * radians;
  const a = Math.sin(lat / 2) ** 2 + Math.cos(origin.lat * radians) * Math.cos(destination.lat * radians) * Math.sin(lng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function PropTechWorkspace(_props: { properties: WorkspaceProperty[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const bottleScrollRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<PropertyMapHandle>(null);
  const analysisRequest = useRef(0);
  const routeRequest = useRef(0);
  const [query, setQuery] = useState("");
  const [scrollLeft, setScrollLeft] = useState(0);
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [point, setPoint] = useState<MapPoint | null>(null);
  const [approximate, setApproximate] = useState(false);
  const [place, setPlace] = useState<MapPlace | null>(null);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [analysis, setAnalysis] = useState<GeoIntelligence | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisFailed, setAnalysisFailed] = useState(false);
  const [nearbyPlaces, setNearbyPlaces] = useState<NearbyPlace[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [routeOrigin, setRouteOrigin] = useState<RouteEndpoint>(CURRENT_LOCATION);
  const [routeDestination, setRouteDestination] = useState<RouteEndpoint>({ kind: "address", label: "" });
  const [routeResult, setRouteResult] = useState<RouteResult | null>(null);
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeMode, setRouteMode] = useState<RouteMode>("DRIVE");
  const [routeNotice, setRouteNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!message || !bottleScrollRef.current) return;
    const surface = bottleScrollRef.current;
    surface.scrollTo({
      top: surface.scrollHeight,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [message]);

  function clearRoute() {
    routeRequest.current++;
    mapRef.current?.clearRoute();
    setRouteResult(null);
    setRouteBusy(false);
    setRouteNotice(null);
  }

  function closeRoute() {
    clearRoute();
    setRouteOpen(false);
  }

  function showPoint(next: MapPoint, isApproximate: boolean) {
    analysisRequest.current++;
    closeRoute();
    setExpanded(false);
    setPoint(next);
    setApproximate(isApproximate);
    setPlace(null);
    setPlaceLoading(false);
    setAnalysis(null);
    setAnalysisBusy(false);
    setAnalysisFailed(false);
    setNearbyPlaces(null);
    setPanelOpen(true);
    setMapError(null);
  }

  async function loadRoute(origin: RouteEndpoint, destination: RouteEndpoint, mode: RouteMode) {
    const request = ++routeRequest.current;
    mapRef.current?.clearRoute();
    setRouteBusy(true);
    setRouteResult(null);
    setRouteNotice(null);
    setMapError(null);
    try {
      if (!origin.label.trim() || !destination.label.trim()) throw new Error("Wpisz punkt początkowy i docelowy.");
      let current: MapPoint | null = null;
      if (origin.kind === "current" || destination.kind === "current") {
        current = await new Promise<MapPoint | null>((resolve) => {
          if (!navigator.geolocation) { resolve(null); return; }
          navigator.geolocation.getCurrentPosition(
            (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
            () => resolve(null),
            { timeout: 10000, maximumAge: 60000 },
          );
        });
        if (request !== routeRequest.current) return;
        if (!current) {
          if (!mapRef.current) throw new Error("Nie można ustalić lokalizacji ani środka mapy.");
          current = mapRef.current.getCenter();
          setRouteNotice("Lokalizacja niedostępna — użyto środka mapy.");
        }
      }
      const endpoint = (value: RouteEndpoint) => value.kind === "address"
        ? { address: value.label.trim() }
        : { point: value.kind === "point" ? value.point : current };
      const from = endpoint(origin);
      const to = endpoint(destination);
      const response = await fetch("/api/geo/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin: from.point, originAddress: from.address,
          destination: to.point, destinationAddress: to.address, mode,
        }),
      });
      if (!response.ok) throw new Error(`Trasa: HTTP ${response.status}`);
      const result: RouteResult = await response.json();
      if (request !== routeRequest.current) return;
      if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
      await mapRef.current.drawRoute(result.encodedPolyline);
      if (request === routeRequest.current) setRouteResult(result);
    } catch (error) {
      console.error("Nie udało się wyznaczyć trasy:", error);
      if (request === routeRequest.current) {
        setMapError(error instanceof Error && error.message === "Wpisz punkt początkowy i docelowy."
          ? error.message : "Nie udało się wyznaczyć lub wyświetlić trasy. Sprawdź adres i spróbuj ponownie.");
      }
    } finally {
      if (request === routeRequest.current) setRouteBusy(false);
    }
  }

  function openRoute(selectedPlace: MapPlace) {
    const destination: RouteEndpoint = selectedPlace.location
      ? { kind: "point", label: selectedPlace.address ? `${selectedPlace.name}, ${selectedPlace.address}` : selectedPlace.name, point: selectedPlace.location }
      : { kind: "address", label: selectedPlace.address || selectedPlace.name };
    setRouteOrigin(CURRENT_LOCATION);
    setRouteDestination(destination);
    setRouteMode("DRIVE");
    setExpanded(false);
    setRouteOpen(true);
    void loadRoute(CURRENT_LOCATION, destination, "DRIVE");
  }

  function orbit(location: MapPoint) {
    try {
      if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
      mapRef.current.orbit(location);
    } catch (error) {
      console.error("Nie udało się uruchomić przelotu:", error);
      setMapError("Nie udało się uruchomić przelotu.");
    }
  }

  async function analyzePoint(selected: MapPoint) {
    const request = ++analysisRequest.current;
    setAnalysisBusy(true);
    setAnalysisFailed(false);
    setAnalysis(null);
    setNearbyPlaces(null);
    setMapError(null);
    const [intelligence, nearby] = await Promise.allSettled([
      (async () => {
        const response = await fetch("/api/geo/intelligence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selected),
        });
        if (!response.ok) throw new Error(`Analiza punktu: HTTP ${response.status}`);
        return await response.json() as GeoIntelligence;
      })(),
      (async () => {
        if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
        return mapRef.current.searchNearby(selected);
      })(),
    ]);
    if (request !== analysisRequest.current) return;
    const errors: string[] = [];
    if (intelligence.status === "fulfilled") setAnalysis(intelligence.value);
    else {
      console.error("Nie udało się przeanalizować punktu:", intelligence.reason);
      errors.push("Nie udało się przeanalizować punktu.");
    }
    if (nearby.status === "fulfilled") setNearbyPlaces(nearby.value);
    else {
      console.error("Nie udało się pobrać miejsc w pobliżu:", nearby.reason);
      const detail = nearby.reason instanceof Error ? nearby.reason.message : String(nearby.reason);
      errors.push(`Diagnostyka Places: ${detail}`);
    }
    if (errors.length) {
      setAnalysisFailed(true);
      setMapError(errors.join(" "));
    }
    setAnalysisBusy(false);
  }

  const ghost = caretAtEnd ? predictSuffix(query) : "";
  const typeMatch = query.match(/^(Sprzedaję|Kupuję)\s+(dom|mieszkanie|działkę|apartament)(?:\s|$)/i);
  const suggestions = typeMatch
    ? LOCATIONS
    : /^(Sprzedaję|Kupuję)\s/i.test(query)
      ? TYPES
      : ["Sprzedaję", "Kupuję", "Sprawdź okolicę"];

  function setText(value: string) {
    setQuery(value);
    setCaretAtEnd(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(value.length, value.length);
      setScrollLeft(inputRef.current?.scrollLeft ?? 0);
    });
  }

  function chooseSuggestion(value: string) {
    if (typeMatch) setText(`${typeMatch[1]} ${typeMatch[2]} ${value} `);
    else if (/^(Sprzedaję|Kupuję)\s/i.test(query)) setText(`${query.match(/^(Sprzedaję|Kupuję)/i)?.[0]} ${value} `);
    else setText(`${value} `);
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
        if (!response.ok) throw new Error(`Intent API: ${response.status}`);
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

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-neutral-900">
      <BiomimeticPropertyMap
        ref={mapRef}
        onMapError={(error) => { setMapError(error); setPlaceLoading(false); }}
        onPoint={showPoint}
        onPlaceLoading={() => {
          analysisRequest.current++;
          closeRoute();
          setExpanded(false);
          setAnalysisBusy(false);
          setPlace(null);
          setMapError(null);
          setPlaceLoading(true);
          setPanelOpen(true);
        }}
        onPlace={(next) => {
          setPlace(next);
          setPlaceLoading(false);
        }}
      />

      {panelOpen && <aside aria-label={routeOpen ? "Nawigacja" : place ? "Szczegóły miejsca" : "Wybrany punkt"} className="crystal-dialog fixed right-4 top-4 z-30 min-h-[90px] w-[86vw] max-w-[345px] rounded-[24px] p-3.5">
        <button type="button" className="crystal-chip float-right px-2 py-1 text-sm" aria-label="Zamknij kartę" onClick={() => {
          analysisRequest.current++;
          closeRoute();
          setPanelOpen(false);
        }}>×</button>
        {placeLoading && <p role="status">Ładowanie miejsca…</p>}
        {place && <>
          <h2 className="truncate pr-3 text-lg font-semibold">{place.name}</h2>
          <p className="truncate text-sm">{place.category || "Miejsce"}{place.rating != null && ` · ★ ${place.rating}`}</p>
          {!routeOpen && <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => openRoute(place)}>Trasa</button>
            <button type="button" className="crystal-chip px-2 py-1 text-xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Zwiń ▴" : "Więcej ▾"}</button>
            {place.location && <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => place.location && orbit(place.location)}>Przelot 360°</button>}
          </div>}
        </>}
        {point && !place && !placeLoading && <>
          <h2 className="pr-10 text-lg font-semibold">Wybrany punkt</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className="crystal-chip px-2 py-1 text-xs" aria-expanded={expanded} onClick={() => {
              if (!expanded && !analysisBusy && !analysis && !nearbyPlaces) void analyzePoint(point);
              setExpanded(!expanded);
            }}>{expanded ? "Zwiń ▴" : "Analiza punktu AI"}</button>
            <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => orbit(point)}>Przelot 360°</button>
          </div>
        </>}
        <div className={`grid transition-all duration-300 ease-out motion-reduce:transition-none ${expanded || routeOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} inert={!expanded && !routeOpen}>
          <div className="min-h-0 overflow-hidden">
            <div className="mt-3 max-h-[min(300px,calc(100dvh-180px))] overflow-y-auto rounded-xl bg-white/10 p-2 shadow-lg">
              {routeOpen && <form className="space-y-2 text-sm" onSubmit={(event) => {
                event.preventDefault();
                void loadRoute(routeOrigin, routeDestination, routeMode);
              }}>
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1 space-y-2">
                    <label className="block text-xs">Skąd
                      <input className="mt-1 w-full rounded-lg bg-white/90 px-2 py-1.5 text-sm text-neutral-900" value={routeOrigin.label} maxLength={500} onChange={(event) => {
                        clearRoute();
                        setRouteOrigin({ kind: "address", label: event.target.value });
                      }} />
                    </label>
                    <label className="block text-xs">Dokąd
                      <input className="mt-1 w-full rounded-lg bg-white/90 px-2 py-1.5 text-sm text-neutral-900" value={routeDestination.label} maxLength={500} onChange={(event) => {
                        clearRoute();
                        setRouteDestination({ kind: "address", label: event.target.value });
                      }} />
                    </label>
                  </div>
                  <button type="button" className="crystal-chip px-2 py-2" aria-label="Zamień kierunek trasy" onClick={() => {
                    setRouteOrigin(routeDestination);
                    setRouteDestination(routeOrigin);
                    void loadRoute(routeDestination, routeOrigin, routeMode);
                  }}>⇅</button>
                </div>
                <button type="button" className="text-xs underline" onClick={() => {
                  const currentIsDestination = routeDestination.kind === "current";
                  if (currentIsDestination) setRouteDestination(CURRENT_LOCATION);
                  else setRouteOrigin(CURRENT_LOCATION);
                  void loadRoute(currentIsDestination ? routeOrigin : CURRENT_LOCATION, currentIsDestination ? CURRENT_LOCATION : routeDestination, routeMode);
                }}>Użyj mojej lokalizacji</button>
                <div className="flex flex-wrap gap-1">
                  {ROUTE_MODES.map((mode) => <button key={mode.value} type="button"
                    className={`crystal-chip px-2 py-1 text-xs ${routeMode === mode.value ? "ring-1 ring-white" : ""}`}
                    aria-pressed={routeMode === mode.value}
                    onClick={() => { setRouteMode(mode.value); void loadRoute(routeOrigin, routeDestination, mode.value); }}
                  >{mode.label}</button>)}
                  <button type="submit" className="crystal-chip px-2 py-1 text-xs">Wyznacz</button>
                </div>
                {routeNotice && <p className="text-xs" role="status">{routeNotice}</p>}
                {routeBusy && <p role="status">Wyznaczanie trasy…</p>}
                {routeResult && <p className="font-semibold">{Math.max(1, Math.round(routeResult.durationSeconds / 60))} min ({(routeResult.distanceMeters / 1000).toLocaleString("pl-PL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km)</p>}
                <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => { closeRoute(); setMapError(null); }}>Zamknij trasę</button>
              </form>}
              {!routeOpen && place && <div className="space-y-2 text-sm">
                {point && <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => {
                  setPlace(null);
                  setExpanded(true);
                  setMapError(null);
                }}>← Wróć do punktu</button>}
                {place.photo && <div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={place.photo} alt={place.name} className="h-36 w-full rounded-xl object-cover" />
                  {place.photoAuthors.length > 0 && <p className="text-xs">Zdjęcie: {place.photoAuthors.join(", ")}</p>}
                </div>}
                {place.ratingCount != null && <p>{place.ratingCount} ocen</p>}
                {place.address && <p>{place.address}</p>}
                {place.hours.length > 0 && <div className="text-xs"><h3 className="font-semibold">Godziny otwarcia</h3>{place.hours.map((line) => <p key={line}>{line}</p>)}</div>}
                <div className="flex flex-wrap gap-2">
                  {place.phone && <a className="crystal-chip px-2 py-1 text-xs" href={`tel:${place.phone.replace(/[^\d+]/g, "")}`}>{place.phone}</a>}
                  {companyWebsite(place.website) && <a className="crystal-chip px-2 py-1 text-xs" href={companyWebsite(place.website) ?? undefined} target="_blank" rel="noopener noreferrer">Strona firmy</a>}
                </div>
                {place.attributions.length > 0 && <p className="text-xs">Dane: {place.attributions.join(", ")}</p>}
                <p className="text-xs">Dane miejsc: Google Maps</p>
              </div>}
              {!routeOpen && point && !place && <div className="space-y-2 text-sm">
                <p>{point.lat.toFixed(6)}, {point.lng.toFixed(6)}</p>
                {approximate && <p className="text-xs">Wybrano środek mapy, ponieważ dokładne współrzędne przytrzymania nie są dostępne.</p>}
                {analysisBusy && <p role="status">Analizowanie…</p>}
                {analysisFailed && !analysisBusy && <button type="button" className="crystal-chip px-2 py-1 text-xs" onClick={() => void analyzePoint(point)}>Ponów analizę</button>}
                {analysis && <div className="space-y-1">
                  <p>Wysokość: {analysis.elevation != null ? `${analysis.elevation.toFixed(0)} m n.p.m.` : "brak danych"}</p>
                  <p>Pogoda: {analysis.weather ? [analysis.weather.temperature != null ? `${analysis.weather.temperature}°C` : null, analysis.weather.conditions].filter(Boolean).join(", ") || "brak danych" : "brak danych"}</p>
                  <p>Powietrze: {analysis.airQuality ? [analysis.airQuality.aqiDisplay, analysis.airQuality.category].filter(Boolean).join(" · ") || "brak danych" : "brak danych"}</p>
                  <p>Słońce: {analysis.solar?.maxSunshineHoursPerYear != null ? `${Math.round(analysis.solar.maxSunshineHoursPerYear)} godz./rok` : "brak danych"}</p>
                </div>}
                {nearbyPlaces && <section>
                  <h3 className="font-semibold">Miejsca w promieniu 2 km</h3>
                  {nearbyPlaces.length ? <ul className="mt-2 space-y-2">
                    {nearbyPlaces.map((nearbyPlace) => <li key={nearbyPlace.id}>
                      <button type="button" className="crystal-chip w-full px-3 py-2 text-left text-sm" onClick={() => {
                        try {
                          if (!mapRef.current) throw new Error("Mapa 3D nie jest dostępna.");
                          mapRef.current.openPlace(nearbyPlace.id);
                        } catch (error) {
                          console.error("Nie udało się otworzyć miejsca:", error);
                          setMapError("Nie udało się otworzyć miejsca.");
                        }
                      }}>
                        {nearbyPlace.name} · {nearbyPlace.category || "Miejsce"}{nearbyPlace.rating != null && ` · ★ ${nearbyPlace.rating}`}
                        {nearbyPlace.location && ` · ${distanceKm(point, nearbyPlace.location).toLocaleString("pl-PL", { maximumFractionDigits: 1 })} km w linii prostej`}
                      </button>
                    </li>)}
                  </ul> : <p className="mt-1">Nie znaleziono miejsc w pobliżu.</p>}
                  <p className="mt-2 text-xs">Dane miejsc: Google Maps</p>
                </section>}
              </div>}
            </div>
          </div>
        </div>
        {mapError && <p role="alert" className="mt-3 text-sm">{mapError} <button type="button" className="underline" onClick={() => setMapError(null)}>Zamknij</button></p>}
      </aside>}
      {minimized && !panelOpen && mapError && <div className="crystal-dialog fixed left-3 top-3 z-30 max-w-sm p-4 text-sm" role="alert">
        {mapError} <button type="button" className="underline" onClick={() => setMapError(null)}>Zamknij</button>
      </div>}

      {minimized ? (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-20 -translate-x-1/2">
          <button ref={restoreRef} type="button" onClick={() => {
            setMinimized(false);
            requestAnimationFrame(() => inputRef.current?.focus());
          }} className="crystal-chip pointer-events-auto px-4 py-2 text-sm font-semibold" aria-label="Przywróć okno AI">AI +</button>
        </div>
      ) : (
        <div className="pointer-events-none fixed left-1/2 top-1/2 z-20 w-[86vw] max-w-[345px] -translate-x-1/2 -translate-y-1/2">
          <div className={`pointer-events-none absolute bottom-full left-0 mb-1.5 flex max-h-[25dvh] w-full items-end justify-between gap-1.5 overflow-auto ${suggestions.length === 3 && !ghost ? "flex-nowrap" : "flex-wrap"}`}>
            {suggestions.map((suggestion) => <button key={suggestion} type="button" className="ai-suggestion font-scifi pointer-events-auto inline-flex shrink-0 cursor-pointer select-none flex-nowrap items-end whitespace-nowrap border-0 text-[11px] text-[#ffffff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => chooseSuggestion(suggestion)}>
              {suggestion === "Sprzedaję" ? <><span className="ai-suggestion-key px-1.5 py-[5px] font-semibold">SPRZED</span><span className="ai-suggestion-base px-1.5 py-[3px]">aję</span></>
                : suggestion === "Kupuję" ? <><span className="ai-suggestion-key px-1.5 py-[5px] font-semibold">KUP</span><span className="ai-suggestion-base px-1.5 py-[3px]">uję</span></>
                : suggestion === "Sprawdź okolicę" ? <><span className="ai-suggestion-base px-1.5 py-[3px]">Sprawdź</span><span className="ai-suggestion-key px-1.5 py-[5px] font-semibold">OKOLICĘ</span></>
                : <span className="ai-suggestion-base px-1.5 py-[3px]">{suggestion}</span>}
            </button>)}
            {ghost && <button type="button" className="ai-suggestion ai-suggestion-base font-scifi pointer-events-auto max-w-full cursor-pointer select-none overflow-hidden text-ellipsis whitespace-nowrap border-0 px-1.5 py-[3px] text-[11px] text-[#ffffff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => setText(`${query}${ghost} `)} aria-label={`Uzupełnij: ${ghost}`}>↹ {ghost}</button>}
          </div>
          <div className="bottle-crystal-lens font-scifi pointer-events-auto relative h-[108px] w-full overflow-hidden rounded-[14px] text-[12px] leading-[1.45] font-medium text-[#ffffff] [text-shadow:0_0_5px_rgba(255,255,255,0.85),0_1px_2px_rgba(0,0,0,0.95)]">
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 345 108">
              <defs>
                <filter id="blown-glass-texture">
                  <feTurbulence type="fractalNoise" baseFrequency="0.018 0.045" numOctaves="2" seed="7" result="noise" />
                  <feSpecularLighting in="noise" surfaceScale="1.6" specularConstant="0.45" specularExponent="28" lightingColor="#d9ffb8">
                    <fePointLight x="290" y="-40" z="140" />
                  </feSpecularLighting>
                </filter>
                <filter id="blown-glass-reflection-blur" x="-30%" y="-50%" width="160%" height="200%">
                  <feGaussianBlur stdDeviation="4" />
                </filter>
                <filter id="bubble-depth-blur" x="-100%" y="-100%" width="300%" height="300%">
                  <feGaussianBlur stdDeviation="0.55" />
                </filter>
                <radialGradient id="blown-glass-reflection">
                  <stop offset="0" stopColor="#efffe0" stopOpacity="1" />
                  <stop offset="1" stopColor="#d9ffb8" stopOpacity="0" />
                </radialGradient>
              </defs>
              <rect width="100%" height="100%" filter="url(#blown-glass-texture)" opacity="0.22" style={{ mixBlendMode: "screen" }} />
              <ellipse cx="288" cy="17" rx="54" ry="17" fill="url(#blown-glass-reflection)" filter="url(#blown-glass-reflection-blur)" opacity="0.26" />
              <g filter="url(#bubble-depth-blur)" opacity="0.45">
                {[[19, 58, 0.6], [29, 86, 0.7], [53, 70, 0.5], [113, 90, 0.6], [201, 66, 0.7], [286, 87, 0.5], [313, 56, 0.6], [327, 91, 0.7]].map(([x, y, radius]) => <g key={`${x}-${y}`}>
                  <circle cx={x} cy={y} r={radius} fill="rgba(3,18,2,0.45)" stroke="rgba(1,10,1,0.65)" strokeWidth="0.35" />
                  <circle cx={x + radius * 0.3} cy={y - radius * 0.3} r="0.22" fill="rgba(225,255,190,0.78)" />
                </g>)}
              </g>
              <g opacity="0.72">
                {[[15, 73, 0.8], [36, 96, 1.1], [48, 61, 0.5], [68, 87, 1.3], [91, 68, 0.7], [151, 92, 0.8], [180, 62, 0.5], [234, 83, 1.2], [278, 69, 0.6], [301, 98, 1.1], [318, 76, 0.9]].map(([x, y, radius]) => <g key={`${x}-${y}`}>
                  <circle cx={x} cy={y} r={radius} fill="rgba(3,18,2,0.45)" stroke="rgba(1,10,1,0.65)" strokeWidth="0.35" />
                  <circle cx={x + radius * 0.3} cy={y - radius * 0.3} r="0.25" fill="rgba(225,255,190,0.78)" />
                </g>)}
                {[[26, 99, -18], [79, 57, 12], [268, 94, -18], [329, 64, 12]].map(([x, y, angle]) => <g key={`${x}-${y}`} transform={`translate(${x} ${y}) rotate(${angle})`}>
                  <ellipse rx="1.6" ry="0.9" fill="rgba(3,18,2,0.45)" stroke="rgba(1,10,1,0.65)" strokeWidth="0.35" />
                  <circle cx="0.55" cy="-0.35" r="0.25" fill="rgba(225,255,190,0.78)" />
                </g>)}
              </g>
            </svg>
            <button type="button" onClick={() => {
              setScrollLeft(0);
              setMinimized(true);
              requestAnimationFrame(() => restoreRef.current?.focus());
            }} aria-label="Minimalizuj okno AI" className="absolute right-0 top-0 z-20 px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-white">−</button>
            <div ref={bottleScrollRef} className="bottle-scroll-surface relative z-10 h-full overflow-y-auto overscroll-contain px-2 py-7 pr-9">
              <form id="bottle-ai-form" onSubmit={submitQuery}>
                <div className="relative min-w-0 overflow-hidden">
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre py-1.5">
                    <div style={{ transform: `translateX(-${scrollLeft}px)` }}><span className="text-transparent" style={{ textShadow: "none" }}>{query}</span><span className="text-white">{ghost}</span></div>
                  </div>
                  <input ref={inputRef} aria-label="Zapytaj AI o nieruchomość" autoComplete="off" maxLength={1000} value={query} onChange={(event) => { setQuery(event.target.value); setCaretAtEnd(event.target.selectionStart === event.target.value.length); }} onSelect={(event) => setCaretAtEnd(event.currentTarget.selectionStart === event.currentTarget.value.length && event.currentTarget.selectionEnd === event.currentTarget.value.length)} onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)} onKeyDown={(event) => {
                    if (ghost && (event.key === "Tab" || event.key === "ArrowRight")) {
                      event.preventDefault();
                      setText(`${query}${ghost} `);
                    }
                  }} placeholder="Jak możemy Ci pomóc?" className="relative w-full bg-transparent py-1.5 text-inherit placeholder:text-white/95 outline-none" />
                </div>
              </form>
              {mapError && !panelOpen && <p role="alert" className="mt-2">{mapError} <button type="button" className="underline" onClick={() => setMapError(null)}>Zamknij</button></p>}
              {message && <p role="status" className="mt-2">{message} <button type="button" className="underline" onClick={() => setMessage(null)}>Zamknij</button></p>}
            </div>
            <button type="submit" form="bottle-ai-form" disabled={busy || !query.trim()} className="absolute bottom-0 right-0 z-20 px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">{busy ? "…" : "Go"}</button>
          </div>
        </div>
      )}
    </main>
  );
}
