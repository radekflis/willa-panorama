import { NextResponse } from "next/server";
import { setTimeout as delay } from "node:timers/promises";
import { fetchMacrostrat, fetchNasa, type ScienceSources } from "@/lib/geo-science";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type GeoVerdictScale = "MACRO" | "REGIONAL" | "LOCAL" | "MICRO";
export type GeoVerdict = {
  scale: GeoVerdictScale;
  entityName: string;
  richText: string;
  source: "gemini" | "fallback";
  scienceSources?: ScienceSources;
};

type VerdictBody = {
  lat: number;
  lng: number;
  range: number;
  surgeScore: "SURGE" | "SCAN";
  intentTrail: string[];
  customQuestion?: string;
  nearestPlace?: {
    name: string;
    type?: string;
    rating?: number;
    address?: string;
  } | null;
  intelligence?: {
    elevation?: number;
    weather?: string;
    aqi?: number;
    sunshineHours?: number;
  } | null;
};

type GeocodeComponent = {
  long_name: string;
  types: string[];
};

type GeocodeResult = {
  formatted_address?: string;
  types?: string[];
  address_components?: GeocodeComponent[];
};

type GeographicLevel = {
  type: "country" | "administrative_area_level_1" | "natural_feature" | "island" | "locality" | "sublocality" | "route";
  name: string;
};

type ReversePlace = {
  address: string | null;
  geographicLevels: GeographicLevel[];
};

type SourceResult<T> =
  | { status: "ok"; data: T }
  | { status: "unavailable" | "skipped"; data: null };

type OverpassData = {
  remark?: string;
  elements: Array<{
    type: "node" | "way" | "relation";
    id: number;
    lat?: number;
    lon?: number;
    center?: { lat: number; lon: number };
    tags?: Record<string, string>;
  }>;
};

type NominatimData = {
  display_name?: string;
  category?: string;
  type?: string;
  lat?: string;
  lon?: string;
  address?: Record<string, string>;
  error?: string;
};

type MeteoData = {
  elevation?: number;
  current?: { temperature_2m?: number; wind_speed_10m?: number; weather_code?: number; time?: string };
  current_units?: { temperature_2m?: string; wind_speed_10m?: string };
};

type WikipediaData = {
  query?: { geosearch?: Array<{ title: string; lat: number; lon: number; dist: number; pageid: number }> };
  error?: { info?: string };
};

type SourceFacts = {
  overpass: SourceResult<OverpassData>;
  nominatim: SourceResult<NominatimData>;
  openMeteo: SourceResult<MeteoData>;
  wikipedia: SourceResult<NonNullable<NonNullable<WikipediaData["query"]>["geosearch"]>>;
  macrostrat: SourceResult<NonNullable<ScienceSources["macrostrat"]>>;
  nasa: SourceResult<NonNullable<ScienceSources["nasa"]>>;
};

const LEVEL_TYPES: GeographicLevel["type"][] = [
  "country",
  "administrative_area_level_1",
  "natural_feature",
  "island",
  "locality",
  "sublocality",
  "route",
];

const SYSTEM_PROMPT = [
  "Jesteś silnikiem Super-Sumy Asertywnej: Rentgenem Obiektu. Zwróć wyłącznie czysty tekst po polsku, bez JSON i formatowania Markdown poza wskazanymi linkami.",
  "ZASADA #1: Zacznij od konkretnego obiektu pod krzyżykiem rozpoznanego w danych Overpass i Nominatim. Jeśli jest to droga, opisz jej nazwę lub numer i rodzaj oraz, o ile potwierdzają to dane, łączone miejscowości, nawierzchnię i ruch. Wyjaśnij praktyczne znaczenie dla szukającego, np. dojazd, tranzyt, ciszę lub potencjał terenu. Analogicznie opisz budynek, wodę, las lub pole.",
  "Obiekty Overpass znajdują się w promieniu 200 m, a wynik Nominatim jest najbliższym znanym obiektem: sama bliskość nie dowodzi, że obiekt leży dokładnie pod krzyżykiem. Środek geometrii Overpass nie jest najbliższym punktem obiektu. Gdy położenie lub tożsamość są niepewne, zaznacz to i nie przedstawiaj sąsiedniego obiektu jako pewnego trafienia.",
  "Nie używaj technicznego żargonu OSM, takiego jak „niesklasyfikowana droga dojazdowa”. Pisz ludzkim, konkretnym językiem o znaczeniu drogi, otoczeniu, walorach i wadach istotnych dla szukającego, wyłącznie w zakresie potwierdzonym przez dane.",
  "Dla range < 3000 m nie opisuj ogólnej geomorfologii regionu zamiast konkretnego obiektu. Na dalszym zbliżeniu dopasuj opis do skali.",
  "Działaj jak Zderzacz: wewnętrznie skonfrontuj Geologa-Sceptyka z Poszukiwaczem Anomalii, następnie podaj ostry, konkretny werdykt oparty na danych Macrostrat, NASA POWER, Overpass i Nominatim oraz pozostałych dostępnych źródłach. Odróżniaj hipotezy od faktów, nie wymyślaj złóż, koncesji, obiektów ani prawdopodobieństw. Dane NASA są historycznymi dziennymi szacunkami dla komórki siatki, nie aktualną pogodą; jednostki i okres podano w danych. Formacje Macrostrat mogą pochodzić z map o różnej skali, nie dowodzą obecności złóż.",
  "Łącz dostępne fakty o obiekcie, aktualnej pogodzie i wietrze z kontekstem pobliskich obiektów Wikipedii. Nie wymyślaj połączeń drogowych, natężenia ruchu, granic działek ani skutków; wnioski przedstawiaj ostrożnie. Pomijaj niedostępne dane i nie traktuj ich braku jako dowodu nieobecności obiektu.",
  "Dla surgeScore SURGE podaj gęsty konkret o jednym miejscu; dla SCAN dopasuj syntezę do skali.",
  "Jeśli intentTrail nie jest pusty, wyraźnie sprofiluj odczyt i dobór nowych linków pod zapisane zainteresowania. Jeśli przekazano customQuestion, odpowiedz na nie.",
  "Napisz po polsku zwięzły, ostry werdykt w 3–4 zdaniach i wpleć w nie 3–4 rubinowe linki w formacie [[Etykieta|layer|Temat warstwy i kontekst]], dopasowane do dostępnych danych i zainteresowań, np. [[Potencjał miedzi i litologia|layer|Litologia, formacje skalne i potencjał złóż miedzi/minerałów]].",
  "Uwzględnij poziomy geokodowania, nearestPlace i intelligence, jeżeli są dostępne. Nigdy nie pokazuj współrzędnych GPS ani technicznych opisów punktu, skali lub kamery, ani zdań w rodzaju „Punkt otacza obszar Wybrany makroregion”.",
].join(" ");

async function sourceJson<T>(name: string, url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
  });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

async function collectSourceFacts(body: VerdictBody, signal: AbortSignal): Promise<SourceFacts> {
  const { lat, lng } = body;
  const around = `(around:200,${lat},${lng})`;
  const query = `[out:json][timeout:2];(way["highway"]${around};nwr["building"]${around};nwr["waterway"]${around};nwr["water"]${around};nwr["landuse"]${around};nwr["natural"]${around};nwr["power"]${around};nwr["amenity"]${around};nwr["shop"]${around};nwr["tourism"]${around};nwr["leisure"]${around};);out center;`;
  const results = await Promise.allSettled([
    sourceJson<OverpassData>("Overpass", "https://overpass-api.de/api/interpreter", signal, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ data: query }).toString(),
    }).then((data) => {
      if (data.remark) throw new Error(`Overpass: ${data.remark}`);
      if (!Array.isArray(data.elements)) throw new Error("Overpass: nieprawidłowa odpowiedź");
      return data;
    }),
    sourceJson<NominatimData>("Nominatim", `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=pl`, signal, {
      headers: { "User-Agent": "WillaPanorama/1.0" },
    }).then((data) => {
      if (data.error) throw new Error(`Nominatim: ${data.error}`);
      if (!data.display_name && !data.address) throw new Error("Nominatim: nieprawidłowa odpowiedź");
      return data;
    }),
    sourceJson<MeteoData>("Open-Meteo", `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,wind_speed_10m,weather_code`, signal).then((data) => {
      if (!data.current) throw new Error("Open-Meteo: brak aktualnej pogody");
      return data;
    }),
    sourceJson<WikipediaData>("Wikipedia", `https://pl.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}|${lng}&gsradius=5000&gslimit=3&format=json`, signal, {
      headers: { "User-Agent": "WillaPanorama/1.0" },
    }).then((data) => {
      if (data.error || !Array.isArray(data.query?.geosearch)) throw new Error(`Wikipedia: ${data.error?.info ?? "nieprawidłowa odpowiedź"}`);
      return data.query.geosearch;
    }),
    fetchMacrostrat(lat, lng, signal),
    fetchNasa(lat, lng, signal),
  ] as const);

  const names = ["Overpass", "Nominatim", "Open-Meteo", "Wikipedia", "Macrostrat", "NASA POWER"];
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") console.error(`Nie udało się pobrać danych (${names[index]}):`, result.reason);
  }
  const source = <T>(result: PromiseSettledResult<T>): SourceResult<NonNullable<T>> => {
    if (result.status === "rejected") return { status: "unavailable", data: null };
    if (result.value == null) return { status: "skipped", data: null };
    return { status: "ok", data: result.value };
  };
  return {
    overpass: source(results[0]),
    nominatim: source(results[1]),
    openMeteo: source(results[2]),
    wikipedia: source(results[3]),
    macrostrat: source(results[4]),
    nasa: source(results[5]),
  };
}

function scaleForRange(range: number): GeoVerdictScale {
  if (range > 150_000) return "MACRO";
  if (range >= 15_000) return "REGIONAL";
  if (range >= 1_500) return "LOCAL";
  return "MICRO";
}

function geographicLevels(results: GeocodeResult[]): GeographicLevel[] {
  const levels = new Map<GeographicLevel["type"], string>();
  for (const type of LEVEL_TYPES) {
    for (const result of results) {
      const component = result.address_components?.find((item) => item.types.includes(type));
      if (component?.long_name) {
        levels.set(type, component.long_name);
        break;
      }
      if (result.types?.includes(type) && result.formatted_address) {
        const name = result.formatted_address.split(",")[0]?.trim();
        if (name) {
          levels.set(type, name);
          break;
        }
      }
    }
  }
  return [...levels].map(([type, name]) => ({ type, name }));
}

async function reverseGeocode(lat: number, lng: number, key: string, signal: AbortSignal): Promise<ReversePlace> {
  const response = await fetch(
    `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=pl&key=${encodeURIComponent(key)}`,
    { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]) },
  );
  if (!response.ok) throw new Error(`Geocoding: HTTP ${response.status}`);
  const data: { status?: string; results?: GeocodeResult[] } = await response.json();
  if (!["OK", "ZERO_RESULTS"].includes(data.status ?? "")) {
    throw new Error(`Geocoding: ${data.status ?? "INVALID_RESPONSE"}`);
  }
  const results = data.results ?? [];
  return {
    address: results[0]?.formatted_address ?? null,
    geographicLevels: geographicLevels(results),
  };
}

function levelName(reverse: ReversePlace, type: GeographicLevel["type"]): string | null {
  return reverse.geographicLevels.find((level) => level.type === type)?.name ?? null;
}

function entityName(body: VerdictBody, reverse: ReversePlace, scale: GeoVerdictScale): string {
  if (scale === "MICRO") {
    return body.nearestPlace?.name ??
      levelName(reverse, "route") ??
      levelName(reverse, "sublocality") ??
      "Wybrany punkt";
  }
  if (scale === "LOCAL") {
    return levelName(reverse, "locality") ??
      levelName(reverse, "sublocality") ??
      body.nearestPlace?.name ??
      levelName(reverse, "route") ??
      "Wybrana okolica";
  }
  if (scale === "REGIONAL") {
    return levelName(reverse, "natural_feature") ??
      levelName(reverse, "island") ??
      levelName(reverse, "locality") ??
      levelName(reverse, "administrative_area_level_1") ??
      "Wybrany region";
  }
  return levelName(reverse, "island") ??
    levelName(reverse, "country") ??
    levelName(reverse, "administrative_area_level_1") ??
    "Wybrany makroregion";
}

async function generateRichText(
  body: VerdictBody,
  reverse: ReversePlace,
  scale: GeoVerdictScale,
  name: string,
  sources: SourceFacts,
  apiKey: string,
  signal: AbortSignal,
): Promise<Pick<GeoVerdict, "entityName" | "richText">> {
  const facts = {
    lat: body.lat,
    lng: body.lng,
    range: body.range,
    scale,
    surgeScore: body.surgeScore,
    intentTrail: body.intentTrail,
    customQuestion: body.customQuestion ?? null,
    suggestedEntityName: name,
    geographicLevels: reverse.geographicLevels,
    reverseGeocodedAddress: reverse.address,
    nearestPlace: body.nearestPlace ?? null,
    intelligence: body.intelligence ?? null,
    sources,
  };
  const geminiSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const requestGemini = (model: string) => fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ parts: [{ text: JSON.stringify(facts) }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1500 },
      }),
      signal: geminiSignal,
    },
  );
  let response = await requestGemini("gemini-3.8-flash");
  if (response.status === 503) {
    await response.body?.cancel();
    await delay(800, undefined, { signal: geminiSignal });
    response = await requestGemini("gemini-3.8-flash");
    if (response.status === 503) {
      await response.body?.cancel();
      response = await requestGemini("gemini-2.5-flash-lite");
    }
  }
  const responseText = await response.text();
  const keyTail = apiKey ? apiKey.slice(-4) : "BRAK";
  let data: { error?: { message?: string }; candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }> } | null;
  try {
    data = JSON.parse(responseText);
  } catch (error) {
    if (response.status !== 200) throw new Error(`Błąd Gemini (${response.status}) [klucz ...${keyTail}]: ${responseText || "Pusta odpowiedź API"}`);
    throw new Error(`Błąd Gemini (${response.status}): błąd parsowania JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status !== 200) throw new Error(`Błąd Gemini (${response.status}) [klucz ...${keyTail}]: ${data?.error?.message ?? responseText}`);
  const finishReason = data?.candidates?.[0]?.finishReason;
  if (finishReason && finishReason !== "STOP") throw new Error(`Gemini: niepełna odpowiedź (${finishReason}).`);
  const raw = data?.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("").trim();
  if (!raw) throw new Error(`Błąd Gemini (${response.status}): API nie zwróciło odczytu.`);
  return { entityName: "", richText: raw };
}

function validBody(value: unknown): value is VerdictBody {
  if (!value || typeof value !== "object") return false;
  const body = value as Partial<VerdictBody>;
  const intelligence = body.intelligence;
  return typeof body.lat === "number" && Number.isFinite(body.lat) && body.lat >= -90 && body.lat <= 90 &&
    typeof body.lng === "number" && Number.isFinite(body.lng) && body.lng >= -180 && body.lng <= 180 &&
    typeof body.range === "number" && Number.isFinite(body.range) && body.range > 0 &&
    (body.surgeScore === "SURGE" || body.surgeScore === "SCAN") &&
    Array.isArray(body.intentTrail) && body.intentTrail.length <= 5 &&
    body.intentTrail.every((label) => typeof label === "string" && label.trim().length > 0) &&
    (body.customQuestion === undefined || (typeof body.customQuestion === "string" && body.customQuestion.trim().length > 0 && body.customQuestion.length <= 2000)) &&
    (body.nearestPlace == null || (
      typeof body.nearestPlace === "object" &&
      typeof body.nearestPlace.name === "string" &&
      body.nearestPlace.name.trim().length > 0 &&
      (body.nearestPlace.type === undefined || typeof body.nearestPlace.type === "string") &&
      (body.nearestPlace.rating === undefined || (typeof body.nearestPlace.rating === "number" && Number.isFinite(body.nearestPlace.rating))) &&
      (body.nearestPlace.address === undefined || typeof body.nearestPlace.address === "string")
    )) &&
    (intelligence == null || (
      typeof intelligence === "object" &&
      (intelligence.elevation === undefined || (typeof intelligence.elevation === "number" && Number.isFinite(intelligence.elevation))) &&
      (intelligence.weather === undefined || typeof intelligence.weather === "string") &&
      (intelligence.aqi === undefined || (typeof intelligence.aqi === "number" && Number.isFinite(intelligence.aqi))) &&
      (intelligence.sunshineHours === undefined || (typeof intelligence.sunshineHours === "number" && Number.isFinite(intelligence.sunshineHours)))
    ));
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane." }, { status: 400 });
  }
  if (!validBody(body)) return NextResponse.json({ error: "Nieprawidłowe dane werdyktu." }, { status: 400 });

  const scale = scaleForRange(body.range);
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ scale, entityName: "", richText: "Brak klucza GEMINI_API_KEY na serwerze", source: "fallback" } satisfies GeoVerdict);
  }
  const mapsKey = process.env.GOOGLE_MAPS_SERVER_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const [sources, reverse] = await Promise.all([
    collectSourceFacts(body, request.signal),
    mapsKey ? reverseGeocode(body.lat, body.lng, mapsKey, request.signal).catch((error) => {
      console.error("Reverse geocoding werdyktu nie powiódł się:", error);
      return { address: null, geographicLevels: [] };
    }) : Promise.resolve({ address: null, geographicLevels: [] }),
  ]);

  const fallbackName = entityName(body, reverse, scale);
  try {
    const generated = await generateRichText(body, reverse, scale, fallbackName, sources, apiKey, request.signal);
    return NextResponse.json({
      scale, ...generated, source: "gemini",
      scienceSources: { macrostrat: sources.macrostrat.data, nasa: sources.nasa.data },
    } satisfies GeoVerdict);
  } catch (error) {
    console.error("Nie udało się wygenerować Super-Sumy Asertywnej:", error);
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "Odpowiedź Gemini trwała zbyt długo. Spróbuj ponownie."
      : (error instanceof Error ? error.message : String(error)).trim() || "Nie udało się uzyskać odpowiedzi Gemini.";
    return NextResponse.json({ scale, entityName: "", richText: message, source: "fallback" } satisfies GeoVerdict);
  }
}
