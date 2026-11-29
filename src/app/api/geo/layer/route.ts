import { NextResponse } from "next/server";
import { z } from "zod";
import { collectScienceSources, scienceSourcesSchema } from "@/lib/geo-science";
import { geoLayerSchema } from "@/lib/geo-layer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function diagnosticLayer(topic: string, detail: string, center: { lat: number; lng: number }) {
  const title = topic.trim().split(/\s+/u).slice(0, 5).join(" ") || "Warstwa diagnostyczna";
  return {
    title,
    confidenceScore: 0,
    zones: [],
    corridors: [],
    markers: [{
      id: "layer-diagnostic",
      name: "Warstwa niedostępna",
      category: "Anomalia Zderzacza" as const,
      lat: center.lat,
      lng: center.lng,
      detail: `Nie udało się wygenerować geometrii: ${detail.slice(0, 350)}`,
    }],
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

const prompt = `Jesteś Zderzaczem geograficznym. Wygeneruj geometrię do narysowania na mapie 3D, odpowiadającą tematowi, współrzędnym, skali i ścieżce zainteresowań.
Zwróć wyłącznie czysty JSON: {"title":"max 5 słów","confidenceScore":0,"zones":[{"id":"...","name":"...","type":"mine|deposit|probability","probability":0,"color":"#ef4444|#f59e0b|#10b981|#06b6d4","center":{"lat":0,"lng":0},"radiusKm":1,"summary":"...","externalUrl":"https://...","nextLayerTopic":"..."}],"corridors":[{"name":"...","color":"#ef4444|#f59e0b|#10b981|#06b6d4","points":[{"lat":0,"lng":0},{"lat":0,"lng":0}]}],"markers":[{"id":"...","name":"...","category":"Kopalnia|Złoże|Anomalia Zderzacza","lat":0,"lng":0,"probability":0,"detail":"...","externalUrl":"https://...","externalLabel":"...","nextLayerTopic":"..."}]}.
Podaj 2–4 strefy, 1–2 korytarze i 3–6 punktów w granicach widocznego/tematycznego regionu. Trzymaj się współrzędnych wejściowych, zakresu i wiarygodnych źródeł. Nie wymyślaj działających kopalń, złóż, koncesji ani precyzyjnych pomiarów. Gdy geologia nie potwierdza zasobu, użyj type probability, nazwij wynik hipotezą i opisz niepewność; probability oznacza ocenę modelu, nie pomiar. Nie podawaj linków, których wiarygodności nie znasz; pola externalUrl i nextLayerTopic można pominąć. Makrostrat może odzwierciedlać mapy różnych skal, a NASA POWER zawiera historyczne estymacje siatkowe, nie aktualne pomiary. Kolory wybieraj wyłącznie z dozwolonej palety. Każda strefa ma być konkretnym obszarem, nie całym kontynentem.`;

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
  if (!apiKey) return NextResponse.json(diagnosticLayer(parsed.data.topic, "Brak klucza GEMINI_API_KEY na serwerze.", parsed.data));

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
      return NextResponse.json(diagnosticLayer(topic, detail, { lat, lng }));
    }
  } catch (error) {
    console.error("Nie udało się wygenerować warstwy:", error);
    const detail = error instanceof Error ? error.message : "Nieznany błąd generowania.";
    return NextResponse.json(diagnosticLayer(topic, detail, { lat, lng }));
  }
}
