import { NextResponse } from "next/server";

export type GeoVerdictScale = "MACRO" | "REGIONAL" | "LOCAL" | "MICRO";
export type GeoVerdict = {
  scale: GeoVerdictScale;
  title: string;
  verdict: string;
  links: Array<{ label: string; action: "route" | "orbit" | "area" }>;
};

type VerdictBody = {
  lat: number;
  lng: number;
  range: number;
  interaction: "tap" | "scan";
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
  short_name?: string;
  types: string[];
};

type GeocodeResult = {
  formatted_address?: string;
  types?: string[];
  address_components?: GeocodeComponent[];
};

type ReversePlace = {
  address: string | null;
  locality: string | null;
  region: string | null;
  country: string | null;
  route: string | null;
  types: string[];
};

function scaleForRange(range: number): GeoVerdictScale {
  if (range > 150_000) return "MACRO";
  if (range >= 15_000) return "REGIONAL";
  if (range >= 1_500) return "LOCAL";
  return "MICRO";
}

function linksForScale(scale: GeoVerdictScale): GeoVerdict["links"] {
  if (scale === "MICRO" || scale === "LOCAL") {
    return [
      { label: "Trasa", action: "route" },
      { label: "Przelot 360°", action: "orbit" },
      { label: "Okolica", action: "area" },
    ];
  }
  if (scale === "REGIONAL") {
    return [
      { label: "Przelot 360°", action: "orbit" },
      { label: "Okolica", action: "area" },
    ];
  }
  return [{ label: "Okolica", action: "area" }];
}

function component(results: GeocodeResult[], type: string): string | null {
  for (const result of results) {
    const match = result.address_components?.find((item) => item.types.includes(type));
    if (match?.long_name) return match.long_name;
  }
  return null;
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
    locality: component(results, "locality") ?? component(results, "postal_town"),
    region: component(results, "administrative_area_level_1"),
    country: component(results, "country"),
    route: component(results, "route"),
    types: results.flatMap((result) => result.types ?? []),
  };
}

function areaName(body: VerdictBody, place: ReversePlace, scale: GeoVerdictScale): string {
  if (scale === "MICRO" && body.nearestPlace?.name) return body.nearestPlace.name;
  if (scale === "MACRO") return place.country ?? place.region ?? "Wybrany obszar";
  if (scale === "REGIONAL") return place.locality ?? place.region ?? body.nearestPlace?.name ?? "Wybrany region";
  return place.locality ?? body.nearestPlace?.name ?? place.route ?? "Wybrana okolica";
}

function metricSentence(intelligence: VerdictBody["intelligence"]): string | null {
  const values: string[] = [];
  if (intelligence?.elevation != null) values.push(`wysokość ${Math.round(intelligence.elevation)} m n.p.m.`);
  if (intelligence?.weather) values.push(`pogoda: ${intelligence.weather}`);
  if (intelligence?.aqi != null) values.push(`AQI ${intelligence.aqi}`);
  if (intelligence?.sunshineHours != null) values.push(`${Math.round(intelligence.sunshineHours)} godz. słońca rocznie`);
  return values.length ? `Parametry: ${values.join(", ")}.` : null;
}

function fallbackVerdict(body: VerdictBody, place: ReversePlace, scale: GeoVerdictScale, title: string): string {
  const nearest = body.nearestPlace;
  const address = nearest?.address ?? place.address;
  const metrics = metricSentence(body.intelligence);

  if (scale === "MICRO") {
    const identity = nearest
      ? `${nearest.name}${nearest.type ? `, ${nearest.type}` : ""}${nearest.rating != null ? `, ocena ${nearest.rating}` : ""}`
      : title;
    return `Oto jest ${identity}${address ? ` — ${address}` : ` — ${body.lat.toFixed(6)}, ${body.lng.toFixed(6)}`}.${metrics ? ` ${metrics}` : ""}`;
  }
  if (scale === "LOCAL") {
    const character = nearest?.type ? `${nearest.type} — ` : "";
    return `Oto jest ${title}: ${character}${place.route ? `otoczenie przy ${place.route}` : address ?? `${body.lat.toFixed(5)}, ${body.lng.toFixed(5)}`}.${metrics ? ` ${metrics}` : ""}`;
  }
  if (scale === "REGIONAL") {
    const kind = place.types.includes("natural_feature") ? "obszar naturalny" : "miejscowość";
    return `Oto jest ${title}${place.region ? ` w regionie ${place.region}` : ""} — ${kind}${nearest?.name ? `; najważniejszy punkt: ${nearest.name}` : ""}.${metrics ? ` ${metrics}` : ""}`;
  }
  return `Oto jest ${title}${place.region ? `; centrum odczytu obejmuje ${place.region}` : `; środek odczytu: ${body.lat.toFixed(2)}, ${body.lng.toFixed(2)}`}. ${address ?? `${title} został odczytany w skali państwo/makroregion`} definiuje aktualny obszar.`;
}

function sentenceCount(value: string): number {
  return value.split(/[.!?]+/u).filter((part) => part.trim()).length;
}

async function generateVerdict(
  body: VerdictBody,
  reverse: ReversePlace,
  scale: GeoVerdictScale,
  title: string,
  key: string,
  signal: AbortSignal,
): Promise<{ title: string; verdict: string }> {
  const facts = {
    lat: body.lat,
    lng: body.lng,
    range: body.range,
    interaction: body.interaction,
    scale,
    title,
    geocoding: reverse,
    nearestPlace: body.nearestPlace ?? null,
    intelligence: body.intelligence ?? null,
  };
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: [
              "Jesteś silnikiem Super-Sumy Asertywnej. Zwróć wyłącznie JSON: {\"title\":\"...\",\"verdict\":\"...\"}.",
              "Verdict ma być krótki, bezkompromisowo konkretny i asertywny, po polsku, maksymalnie 2 zdania.",
              "Styl: \"Oto jest!\". Zero ogólników, przypuszczeń, reklam, porad i zdań o braku danych.",
              "Opieraj się wyłącznie na przekazanych faktach. Nie zmieniaj skali: MACRO, REGIONAL, LOCAL albo MICRO.",
              "MACRO podaje nazwę, centrum i jeden wyróżnik; REGIONAL konkret typu lub miejsca i główny walor; LOCAL profil, atuty i warunki; MICRO jeden konkretny punkt z nazwą, kategorią, oceną, adresem i terenem.",
            ].join(" "),
          }],
        },
        contents: [{ parts: [{ text: JSON.stringify(facts) }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0 },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    },
  );
  if (!response.ok) throw new Error(`Gemini: ${response.status}`);
  const data: { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> } = await response.json();
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error("Gemini nie zwróciło werdyktu.");
  const result: { title?: unknown; verdict?: unknown } = JSON.parse(raw);
  if (typeof result.title !== "string" || !result.title.trim() ||
      typeof result.verdict !== "string" || !result.verdict.trim() ||
      result.title.length > 120 || result.verdict.length > 600 || sentenceCount(result.verdict) > 2) {
    throw new Error("Nieprawidłowy format Super-Sumy Asertywnej.");
  }
  return { title: result.title.trim(), verdict: result.verdict.trim() };
}

function validBody(value: unknown): value is VerdictBody {
  if (!value || typeof value !== "object") return false;
  const body = value as Partial<VerdictBody>;
  const intelligence = body.intelligence;
  return typeof body.lat === "number" && Number.isFinite(body.lat) && body.lat >= -90 && body.lat <= 90 &&
    typeof body.lng === "number" && Number.isFinite(body.lng) && body.lng >= -180 && body.lng <= 180 &&
    typeof body.range === "number" && Number.isFinite(body.range) && body.range > 0 &&
    (body.interaction === "tap" || body.interaction === "scan") &&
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
  let reverse: ReversePlace = { address: null, locality: null, region: null, country: null, route: null, types: [] };
  if (mapsKey) {
    try {
      reverse = await reverseGeocode(body.lat, body.lng, mapsKey, request.signal);
    } catch (error) {
      console.error("Reverse geocoding werdyktu nie powiódł się:", error);
    }
  }

  const fallbackTitle = areaName(body, reverse, scale);
  let generated = { title: fallbackTitle, verdict: fallbackVerdict(body, reverse, scale, fallbackTitle) };
  const aiKey = process.env.GEMINI_API_KEY;
  if (aiKey) {
    try {
      generated = await generateVerdict(body, reverse, scale, fallbackTitle, aiKey, request.signal);
    } catch (error) {
      console.error("Super-Suma Asertywna użyła szablonu:", error);
    }
  }

  return NextResponse.json({ scale, ...generated, links: linksForScale(scale) } satisfies GeoVerdict);
}
