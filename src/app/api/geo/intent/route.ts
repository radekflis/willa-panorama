import { NextResponse } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const requestSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  currentLat: z.number().finite().min(-90).max(90),
  currentLng: z.number().finite().min(-180).max(180),
});

const intentSchema = z.object({
  targetLat: z.number().finite().min(-90).max(90),
  targetLng: z.number().finite().min(-180).max(180),
  targetRange: z.number().finite().positive().max(20_000_000),
  placeName: z.string().trim().min(1).max(160),
  shortVerdict: z.string().trim().min(1).max(300),
  rubyLinks: z.array(z.object({
    label: z.string().trim().min(1).max(80),
    action: z.enum(["layer", "fly"]),
    topic: z.string().trim().min(1).max(240),
  })).min(3).max(4),
});

export type GeoIntentResult = z.infer<typeof intentSchema>;

const prompt = `Odpowiedz wyłącznie poprawnym JSON-em w języku polskim o strukturze:
{"targetLat":0,"targetLng":0,"targetRange":3500,"placeName":"...","shortVerdict":"...","rubyLinks":[{"label":"...","action":"layer","topic":"..."}]}
Rozpoznaj intencję geograficzną i wybierz najlepiej pasujący cel oraz skalę: konkretny obiekt zwykle 3500 m, region nawet 120000 m. Dla zapytania o pustynię i miedź w Mauretanii kieruj w pas miedziowy Akjoujt / Guelb Moghrein, około 19.74, -14.38, z zasięgiem regionalnym. Krótki werdykt ma być konkretny, ostry i liczyć maksymalnie 15 słów. Zwróć dokładnie 3 albo 4 czytelne linki z action równym "layer" albo "fly"; topic ma być konkretnym tematem dla Warstwy lub celem alternatywnego lotu. Nie wymyślaj pewnych złóż, koncesji ani wyników badań: odróżniaj hipotezę od potwierdzonego faktu. Współrzędne muszą mieścić się w granicach Ziemi.`;

function parseModelJson(value: string): unknown {
  const raw = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  return JSON.parse(raw);
}

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: "Podaj intencję i prawidłowe współrzędne mapy." }, { status: 400 });

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return NextResponse.json({ error: "Brak klucza GEMINI_API_KEY na serwerze." }, { status: 503 });

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt }] },
          contents: [{ parts: [{ text: JSON.stringify({ ...parsed.data, instruction: parsed.data.query }) }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: 1000 },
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
    const raw = candidate.content.parts.map((part) => part.text ?? "").join("");
    const intent = intentSchema.parse(parseModelJson(raw));
    const shortVerdict = intent.shortVerdict.split(/(?<=[.!?])\s+/u)[0].split(/\s+/u).slice(0, 15).join(" ");
    return NextResponse.json({ ...intent, shortVerdict });
  } catch (error) {
    console.error("Nie udało się rozwiązać intencji geograficznej:", error);
    return NextResponse.json({ error: "Nie udało się rozpoznać intencji. Spróbuj sformułować ją krócej." }, { status: 502 });
  }
}