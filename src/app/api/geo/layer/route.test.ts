import { strict as assert } from "node:assert";
import { test } from "node:test";
import { POST } from "./route";

test("warstwa używa przekazanych źródeł, czyści markdown i odrzuca błędne odpowiedzi", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalError = console.error;
  const calls: string[] = [];
  let generated = JSON.stringify({
    title: "Litologia", category: "LITOLOGIA", confidenceScore: 60,
    confidenceLabel: "Pewność przy ograniczonych danych", executiveVerdict: "Dane wymagają weryfikacji.",
    metrics: [{ label: "Skała", value: "Piaskowiec", accent: "amber" }],
    hotspots: [], deepDiveLinks: [{ label: "Skały", topic: "Rodzaje skał" }], externalSources: [],
  });
  process.env.GEMINI_API_KEY = "test-key";
  console.error = () => {};
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    assert.match(String(input), /gemini-3\.8-flash/);
    const body = JSON.parse(String(init?.body));
    const facts = JSON.parse(body.contents[0].parts[0].text);
    assert.equal(facts.sources.macrostrat[0].lith, "sandstone");
    assert.equal(body.generationConfig.maxOutputTokens, 1500);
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
    assert.equal((await response.json()).metrics[0].value, "Piaskowiec");
    assert.equal(calls.length, 1);
    generated = '{"title":"niepełny"}';
    assert.equal((await POST(request(body))).status, 502);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});
