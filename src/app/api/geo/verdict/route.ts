import { NextResponse } from "next/server";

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
  interaction: "tap" | "scan";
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
  "Rozpoznaj DOKŁADNY obiekt, na który patrzy użytkownik w skali range: bardzo duże oddalenie oznacza wyspę, kraj lub makroregion; średnie miasto, jezioro, pasmo górskie lub gminę; poniżej 1500 m dzielnicę, ulicę lub konkretny obiekt.",
  "Napisz po polsku bogaty, konkretny, mięsisty odczyt: 5–8 zwięzłych, bardzo treściwych zdań, około 600–900 znaków. Podaj najważniejsze fakty, charakter, geografię, mikroklimat, kluczowe punkty, walory życiowe/inwestycyjne i komunikację. Bez wahań, lania wody i wspólnych ogólników.",
  "Wpleć bezpośrednio w zdania dokładnie 6–10 tokenów [[Etykieta|akcja|parametr]]. Dozwolone akcje: fly dla konkretnego miejsca, ask dla pogłębienia tematu, orbit wyłącznie z parametrem current i route wyłącznie z parametrem current.",
  "Parametry fly muszą być realnymi, jednoznacznymi nazwami geograficznymi z przekazanych danych lub wiedzy o dokładnie rozpoznanym obiekcie. Parametry ask mają być kompletnymi pytaniami po polsku o ten sam obiekt. Dodaj orbit i route dokładnie jako [[Przelot 360°|orbit|current]] i [[Wyznacz trasę|route|current]].",
  "Opieraj odczyt na wszystkich przekazanych sygnałach: lat/lng, range w metrach, poziomach geokodowania, nearestPlace i intelligence. Nie zmieniaj skali i nie pisz „brak danych”. Jeżeli przekazano customQuestion, odpowiedz na nie pogłębionym odczytem, nadal z 6–10 tokenami.",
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
    { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) },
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
  return [...value.matchAll(/\[\[([^\]|]+)\|(fly|ask|orbit|route)\|([^\]]+)\]\]/gu)].length;
}

function countSentences(value: string): number {
  return value.replace(/\[\[[^\]]+\]\]/gu, "link").split(/[.!?]+/u).filter((part) => part.trim()).length;
}

function fallbackRichText(body: VerdictBody, reverse: ReversePlace, scale: GeoVerdictScale, name: string): string {
  const region = levelName(reverse, "administrative_area_level_1");
  const locality = levelName(reverse, "locality") ?? levelName(reverse, "sublocality");
  const country = levelName(reverse, "country");
  const address = body.nearestPlace?.address ?? reverse.address;
  const elevation = body.intelligence?.elevation;
  const weather = body.intelligence?.weather;
  const aqi = body.intelligence?.aqi;
  const sunshine = body.intelligence?.sunshineHours;
  const place = body.nearestPlace;
  const facts = [
    `${name} jest celem tego odczytu na skali ${scale.toLowerCase()} przy wysokości ${Math.round(body.range).toLocaleString("pl-PL")} m.`,
    region ? `${name} leży w regionie ${region}${country ? `, w kraju ${country}` : ""}.` : `${name} wyznacza centrum współrzędnych ${body.lat.toFixed(5)}, ${body.lng.toFixed(5)}.`,
    address ? `Adres geograficzny odczytu to ${address}.` : `Najdokładniejsza lokalizacja to ${body.lat.toFixed(5)}, ${body.lng.toFixed(5)}.`,
    place ? `Najbliższy obiekt to ${place.name}${place.type ? `, kategoria ${place.type}` : ""}${place.rating != null ? `, ocena ${place.rating}` : ""}.` : `Punkt otacza obszar ${locality ?? name}, rozpoznany w skali aktualnej kamery.`,
    `[[Geografia i dojazd|ask|Opisz konkretne położenie, geografię i komunikację dla: ${name}]] Kluczowe walory zależą od położenia względem centrum i głównych kierunków dojazdu.`,
    `${elevation != null ? `Wysokość terenu wynosi ${Math.round(elevation)} m n.p.m.` : `Miejsce pozostaje w tej samej strefie wysokościowej co najbliższy teren.`} ${weather ? `Aktualna pogoda: ${weather}.` : ""}`,
    `${aqi != null ? `Jakość powietrza ma AQI ${aqi}.` : ""} ${sunshine != null ? `Potencjał słoneczny: ${Math.round(sunshine)} godz./rok.` : ""} [[Klimat i słońce|ask|Opisz szczegółowo klimat, temperatury i nasłonecznienie dla: ${name}]]`,
    `[[Ceny nieruchomości|ask|Podaj konkretne widełki cen nieruchomości i potencjał inwestycyjny dla: ${name}]] [[${locality ?? name}|fly|${locality ?? name}]] [[Okolica celu|ask|Wskaż kluczowe punkty, codzienne usługi i walory życiowe w okolicy: ${name}]] [[Przelot 360°|orbit|current]] [[Wyznacz trasę|route|current]]`,
  ];
  return facts.filter((item) => item.trim()).join(" ");
}

async function generateRichText(
  body: VerdictBody,
  reverse: ReversePlace,
  scale: GeoVerdictScale,
  name: string,
  key: string,
  signal: AbortSignal,
): Promise<Pick<GeoVerdict, "entityName" | "richText">> {
  const facts = {
    lat: body.lat,
    lng: body.lng,
    range: body.range,
    scale,
    interaction: body.interaction,
    customQuestion: body.customQuestion ?? null,
    suggestedEntityName: name,
    geographicLevels: reverse.geographicLevels,
    reverseGeocodedAddress: reverse.address,
    nearestPlace: body.nearestPlace ?? null,
    intelligence: body.intelligence ?? null,
  };
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ parts: [{ text: JSON.stringify(facts) }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    },
  );
  if (!response.ok) throw new Error(`Gemini: ${response.status}`);
  const data: { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> } = await response.json();
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error("Gemini nie zwróciło odczytu.");
  const result: { entityName?: unknown; richText?: unknown } = JSON.parse(raw);
  if (typeof result.entityName !== "string" || !result.entityName.trim() ||
      typeof result.richText !== "string" || !result.richText.trim() ||
      result.entityName.length > 160 || result.richText.length > 1800 ||
      countSentences(result.richText) < 5 || countSentences(result.richText) > 8 ||
      countTokens(result.richText) < 6 || countTokens(result.richText) > 10) {
    throw new Error("Nieprawidłowy odczyt Super-Sumy Asertywnej.");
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
    (body.interaction === "tap" || body.interaction === "scan") &&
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
  const fallback: GeoVerdict = {
    scale,
    entityName: fallbackName,
    richText: fallbackRichText(body, reverse, scale, fallbackName),
    source: "fallback",
  };
  const aiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!aiKey) return NextResponse.json(fallback);

  try {
    const generated = await generateRichText(body, reverse, scale, fallbackName, aiKey, request.signal);
    return NextResponse.json({ scale, ...generated, source: "gemini" } satisfies GeoVerdict);
  } catch (error) {
    console.error("Super-Suma Asertywna użyła odczytu awaryjnego:", error);
    return NextResponse.json(fallback);
  }
}
