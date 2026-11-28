import { NextResponse } from "next/server";
import { setTimeout as delay } from "node:timers/promises";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export type GeoVerdictScale = "MACRO" | "REGIONAL" | "LOCAL" | "MICRO";
export type GeoVerdict = {
  scale: GeoVerdictScale;
  entityName: string;
  richText: string;
  source: "gemini" | "fallback";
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
  "Jesteś silnikiem Super-Sumy Asertywnej. Zwróć wyłącznie poprawny JSON: {\"entityName\":\"...\",\"richText\":\"...\"}.",
  "Rozpoznaj konkretny obiekt geograficzny pod lat i lng adekwatny do wysokości kamery range: kraj, wyspę, morze, pasmo górskie, miasto, jezioro lub dzielnicę.",
  "Zacznij od najbardziej gwałtownej, kontrastowej lub wyjątkowej cechy geografii, ekologii, pogody albo natury tego miejsca, na przykład zderzenia mas powietrza, uskoku, mikroklimatu, rzadkiego ekosystemu lub nasłonecznienia. Unikaj ogólników i nie wymyślaj faktów.",
  "Dla surgeScore SURGE podaj gęsty, chirurgiczny konkret o jednym miejscu; dla SCAN przedstaw szeroką, żywą syntezę całego obszaru, wyspy lub regionu.",
  "Jeśli intentTrail nie jest pusty, wyraźnie sprofiluj odczyt i dobór nowych linków pod zapisane zainteresowania. Jeśli przekazano customQuestion, odpowiedz na nie.",
  "Napisz po polsku 5–7 treściwych zdań i wpleć w nie 6–8 linków wyłącznie w formacie [[Etykieta|fly|Nazwa miejsca]] albo [[Etykieta|ask|Konkretne pytanie o ekologię, pogodę lub geografię tego miejsca]]. Nazwy miejsc muszą być realne i jednoznaczne, a pytania kompletne.",
  "Uwzględnij poziomy geokodowania, nearestPlace i intelligence, jeżeli są dostępne. Nigdy nie pokazuj współrzędnych GPS ani technicznych opisów punktu, skali lub kamery, ani zdań w rodzaju „Punkt otacza obszar Wybrany makroregion”.",
].join(" ");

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
    { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]) },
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

function countTokens(value: string): number {
  return [...value.matchAll(/\[\[([^\]|]+)\|(fly|ask)\|([^\]]+)\]\]/gu)].length;
}

function countSentences(value: string): number {
  return value.replace(/\[\[[^\]]+\]\]/gu, "link").split(/[.!?]+/u).filter((part) => part.trim()).length;
}

async function generateRichText(
  body: VerdictBody,
  reverse: ReversePlace,
  scale: GeoVerdictScale,
  name: string,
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
  };
  const requestGemini = (model: string) => fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ parts: [{ text: JSON.stringify(facts) }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.6,
          maxOutputTokens: 450,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(22_000)]),
    },
  );
  let response = await requestGemini("gemini-3.8-flash");
  if (response.status === 503) {
    await response.body?.cancel();
    await delay(800, undefined, { signal });
    response = await requestGemini("gemini-3.8-flash");
    if (response.status === 503) {
      await response.body?.cancel();
      response = await requestGemini("gemini-2.5-flash-lite");
    }
  }
  const responseText = await response.text();
  const keyTail = apiKey ? apiKey.slice(-4) : "BRAK";
  let data: { error?: { message?: string }; candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> } | null;
  try {
    data = JSON.parse(responseText);
  } catch (error) {
    if (response.status !== 200) throw new Error(`Błąd Gemini (${response.status}) [klucz ...${keyTail}]: ${responseText || "Pusta odpowiedź API"}`);
    throw new Error(`Błąd Gemini (${response.status}): błąd parsowania JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status !== 200) throw new Error(`Błąd Gemini (${response.status}) [klucz ...${keyTail}]: ${data?.error?.message ?? responseText}`);
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error(`Błąd Gemini (${response.status}): API nie zwróciło odczytu.`);
  let result: { entityName?: unknown; richText?: unknown } | null;
  try {
    result = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Błąd Gemini (${response.status}): błąd parsowania JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!result || typeof result.entityName !== "string" || !result.entityName.trim() ||
      typeof result.richText !== "string" || !result.richText.trim() ||
      result.entityName.length > 160 || result.richText.length > 3000 ||
      countSentences(result.richText) < 5 || countSentences(result.richText) > 7 ||
      countTokens(result.richText) < 6 || countTokens(result.richText) > 8 ||
      (result.richText.match(/\[\[/gu)?.length ?? 0) !== countTokens(result.richText) ||
      /(?:-?\d{1,3}[.,]\d{2,}\s*[,;/]\s*-?\d{1,3}[.,]\d{2,}|współrzędn|punkt otacza obszar)/iu.test(`${result.entityName} ${result.richText}`)) {
    throw new Error(`Błąd Gemini (${response.status}): nieprawidłowy odczyt Super-Sumy Asertywnej.`);
  }
  return { entityName: result.entityName.trim(), richText: result.richText.trim() };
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
  let reverse: ReversePlace = { address: null, geographicLevels: [] };
  if (mapsKey) {
    try {
      reverse = await reverseGeocode(body.lat, body.lng, mapsKey, request.signal);
    } catch (error) {
      console.error("Reverse geocoding werdyktu nie powiódł się:", error);
    }
  }

  const fallbackName = entityName(body, reverse, scale);
  try {
    const generated = await generateRichText(body, reverse, scale, fallbackName, apiKey, request.signal);
    return NextResponse.json({ scale, ...generated, source: "gemini" } satisfies GeoVerdict);
  } catch (error) {
    console.error("Nie udało się wygenerować Super-Sumy Asertywnej:", error);
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ scale, entityName: "", richText: message, source: "fallback" } satisfies GeoVerdict);
  }
}
