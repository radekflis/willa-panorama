export interface SmokePointProperties {
  source_id: string;
  source_title: string;
  sources?: string[];
  merged_count?: number;
  protocol: string;
  title: string;
  assertive_weight: number;
  audio_url?: string | null;
  image?: string | null;
  attributes: Record<string, unknown>;
}

export interface SmokeFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: SmokePointProperties;
}

export interface SmokeResponse {
  query: string | null;
  routed_sources_count: number;
  responding_sources_count: number;
  raw_points_count: number;
  resolved_points_count: number;
  live_synergy_multiplier: number;
  live_super_sum: number;
  sources: Array<{
    id: string;
    title: string;
    protocol: string;
    assertive_weight: number;
    responded: boolean;
  }>;
  data: {
    type: "FeatureCollection";
    features: SmokeFeature[];
  };
  rubyKeywords: string[];
}

function extractRubyKeywords(features: SmokeFeature[], maxCount = 5): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];

  for (const feat of features) {
    const raw = (feat.properties?.title || feat.properties?.source_title || "").trim();
    if (!raw) continue;
    const clean = raw
      .replace(/^(Skały:|Lot:|Dźwięk:|Pogoda:)\s*/i, "")
      .split(/[–—(|,]/)[0]
      .trim()
      .slice(0, 26);

    const key = clean.toLowerCase();
    if (clean.length >= 2 && !seen.has(key)) {
      seen.add(key);
      keywords.push(clean);
    }
    if (keywords.length >= maxCount) break;
  }
  return keywords;
}

export async function queryQuantumSmoke(
  bbox: [number, number, number, number],
  query?: string | null
): Promise<SmokeResponse> {
  const res = await fetch("/api/sprytolupa/smoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bbox,
      query: query?.trim() || null,
      includeGems: true
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error || `HTTP ${res.status}`);
  }

  const json = await res.json();
  const features: SmokeFeature[] = Array.isArray(json?.data?.features) ? json.data.features : [];
  return {
    ...json,
    rubyKeywords: extractRubyKeywords(features, 5)
  };
}
