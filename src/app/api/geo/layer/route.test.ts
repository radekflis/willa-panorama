import { strict as assert } from "node:assert";
import { test } from "node:test";
import { POST } from "./route";

test("warstwa używa przekazanych źródeł, czyści markdown i odrzuca błędne odpowiedzi", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalError = console.error;
  const calls: string[] = [];
  let generated = JSON.stringify({
    title: "Pas litologiczny", confidenceScore: 60,
    zones: [
      { id: "zone-1", name: "Strefa testowa", type: "probability", probability: 60, color: "#f59e0b", center: { lat: 40, lng: -105 }, radiusKm: 3, summary: "Hipoteza wymagająca weryfikacji." },
      { id: "zone-2", name: "Druga strefa", type: "deposit", probability: 45, color: "#10b981", center: { lat: 40.1, lng: -105.1 }, radiusKm: 2, summary: "Druga hipoteza testowa." },
    ],
    corridors: [{ name: "Pas testowy", color: "#06b6d4", points: [{ lat: 40, lng: -105 }, { lat: 40.1, lng: -105.1 }] }],
    markers: [
      { id: "marker-1", name: "Punkt testowy", category: "Anomalia Zderzacza", lat: 40, lng: -105, detail: "Przykładowy punkt do weryfikacji." },
      { id: "marker-2", name: "Drugi punkt", category: "Kopalnia", lat: 40.1, lng: -105.1, detail: "Drugi punkt testowy." },
      { id: "marker-3", name: "Trzeci punkt", category: "Złoże", lat: 40.2, lng: -105.2, detail: "Trzeci punkt testowy." },
    ],
  });
  process.env.GEMINI_API_KEY = "test-key";
  console.error = () => {};
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    assert.match(String(input), /gemini-3\.8-flash/);
    const body = JSON.parse(String(init?.body));
    const facts = JSON.parse(body.contents[0].parts[0].text);
    assert.equal(facts.sources.macrostrat[0].lith, "sandstone");
    assert.equal(body.generationConfig.maxOutputTokens, 2048);
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: `\`\`\`json\n${generated}\n\`\`\`` }] } }] });
  };
  const body = {
    lat: 40, lng: -105, range: 1000, topic: "Litologia", intentTrail: [],
    macrostrat: [{ name: "Formacja", lith: "sandstone", t_int_name: null, b_int_name: null, environ: null }],
    nasa: null,
  };
  const request = (value: unknown) => new Request("http://localhost/api/geo/layer", { method: "POST", body: JSON.stringify(value) });
  try {
    assert.equal((await POST(request({ ...body, lat: 91 }))).status, 400);
    const response = await POST(request(body));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).zones[0].name, "Strefa testowa");
    assert.equal(calls.length, 1);
    generated = '{"title":"niepełny"}';
    const fallback = await POST(request(body));
    assert.equal(fallback.status, 200);
    assert.equal((await fallback.json()).zones.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});
