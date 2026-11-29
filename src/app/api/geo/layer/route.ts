import { NextResponse } from "next/server";
import { z } from "zod";
import { collectScienceSources, scienceSourcesSchema } from "@/lib/geo-science";
import { geoLayerSchema } from "@/lib/geo-layer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function diagnosticLayer(topic: string, detail: string) {
  return {
    title: `Warstwa: ${topic.slice(0, 180)}`,
    category: "Warstwa diagnostyczna",
    confidenceScore: 0,
    confidenceLabel: "Brak zweryfikowanej analizy; wynik nie jest oceną terenu.",
    executiveVerdict: `Nie udało się wygenerować pełnej analizy warstwy. Diagnostyka: ${detail.slice(0, 500)}`,
    metrics: [],
    hotspots: [],
    deepDiveLinks: [],
    externalSources: [],
  };
}

const bodySchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  range: z.number().finite().positive(),
  topic: z.string().trim().min(1).max(2000),
  parentLayerTitle: z.string().trim().min(1).max(2000).optional(),
  intentTrail: z.array(z.string().trim().min(1).max(2000)).max(5),
  macrostrat: scienceSourcesSchema.shape.macrostrat.optional(),
  nasa: scienceSourcesSchema.shape.nasa.optional(),
});

const prompt = `Jesteś Zderzaczem Super-Sumy Asertywnej. Skonfrontuj wewnętrznie Geologa-Sceptyka z Poszukiwaczem Anomalii i wygeneruj analityczną warstwę po polsku, odpowiadającą tematowi i ścieżce zainteresowań.
Zwróć wyłącznie JSON o strukturze:
{"title":"...", "category":"...", "confidenceScore":0, "confidenceLabel":"...", "executiveVerdict":"...", "metrics":[{"label":"...","value":"...","accent":"emerald|amber|rose|cyan"}], "hotspots":[{"name":"...","detail":"...","lat":0,"lng":0}], "deepDiveLinks":[{"label":"...","topic":"..."}], "externalSources":[{"label":"...","url":"https://..."}]}.
ExecutiveVerdict ma zawierać zwięzły, ostry werdykt w 3–4 zdaniach. Podaj 3–4 dalsze tematy w deepDiveLinks jako obiekty label i topic (interfejs pokaże je jako rubinowe linki), bez wstawiania znaczników linków do tekstu JSON. Pozostałe pola zachowaj zwięzłe. Podaj metryki tylko na podstawie danych, z jednostkami i okresem. NASA POWER to historyczne dzienne szacunki dla komórki siatki, a formacje Macrostrat mogą pochodzić z map o różnej skali. Brak danych nie dowodzi braku zjawiska. Nie wymyślaj złóż, koncesji, nazw, współrzędnych, pomiarów ani źródeł. Hotspoty i linki zewnętrzne podawaj wyłącznie gdy są wiarygodnie znane; w przeciwnym razie użyj pustych tablic. ConfidenceScore to ocena pewności wniosku, nie prawdopodobieństwo występowania złoża; wyjaśnij jej ograniczenia w confidenceLabel i werdykcie. Nie sugeruj precyzji wykraczającej poza dostępne dane.`;

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: "Nieprawidłowe dane warstwy." }, { status: 400 });
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return NextResponse.json(diagnosticLayer(parsed.data.topic, "Brak klucza GEMINI_API_KEY na serwerze."));

  const { lat, lng, range, topic, parentLayerTitle, intentTrail, macrostrat, nasa } = parsed.data;
  try {
    const sources = await collectScienceSources(lat, lng, request.signal, { macrostrat, nasa });
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt }] },
          contents: [{ parts: [{ text: JSON.stringify({ lat, lng, range, topic, parentLayerTitle, intentTrail, sources }) }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: 2048, temperature: 0.5 },
        }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]),
      },
    );
    if (!response.ok) throw new Error(`Gemini: HTTP ${response.status}`);
    const result = z.object({
      candidates: z.array(z.object({
        finishReason: z.string().optional(),
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
      })).min(1),
    }).parse(await response.json());
    const candidate = result.candidates[0];
    if (candidate.finishReason && candidate.finishReason !== "STOP") throw new Error(`Gemini: niepełna odpowiedź (${candidate.finishReason})`);
    const raw = candidate.content.parts.map((part) => part.text ?? "").join("").trim()
      .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    try {
      const layer = geoLayerSchema.parse(JSON.parse(raw));
      return NextResponse.json(layer);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Odpowiedź modelu nie jest poprawnym JSON-em warstwy.";
      console.error("Nie udało się sparsować JSON warstwy:", error);
      return NextResponse.json(diagnosticLayer(topic, detail));
    }
  } catch (error) {
    console.error("Nie udało się wygenerować warstwy:", error);
    const detail = error instanceof Error ? error.message : "Nieznany błąd generowania.";
    return NextResponse.json(diagnosticLayer(topic, detail));
  }
}
