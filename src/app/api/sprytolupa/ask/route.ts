type Match = {
  name: string | null;
  commodity: string | null;
  country: string | null;
  layer_slug: string;
  lng: number;
  lat: number;
};

const countries = {
  mauretania: { name: 'Mauritania', label: 'Mauretania', lng: -10.94, lat: 20.25 },
  polska: { name: 'Poland', label: 'Polska', lng: 19.15, lat: 52.13 },
} as const;

const countryAliases: Record<string, keyof typeof countries> = {
  mauretania: 'mauretania', mauretanii: 'mauretania', mauritania: 'mauretania',
  polska: 'polska', polski: 'polska', polsce: 'polska', poland: 'polska',
};

const commodities: Record<string, string[]> = {
  miedz: ['copper', 'cu'], copper: ['copper', 'cu'], cu: ['copper', 'cu'],
  zelazo: ['iron', 'fe'], iron: ['iron', 'fe'], fe: ['iron', 'fe'],
  zloto: ['gold', 'au'], gold: ['gold', 'au'], au: ['gold', 'au'],
  fosforany: ['phosphate'], phosphate: ['phosphate'],
  gips: ['gypsum'], gypsum: ['gypsum'], uran: ['uranium'], uranium: ['uranium'],
};

const ignored = new Set(['w', 'we', 'z', 'i', 'oraz', 'in', 'of', 'and', 'the', 'znajdz', 'szukaj', 'pokaz', 'mineral', 'minerals', 'mineraly', 'zloze', 'zloza', 'deposits', 'deposit']);
const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Nieprawidłowe zapytanie.' }, { status: 400 });
  }
  const query = typeof body === 'object' && body !== null && 'query' in body ? body.query : null;
  if (typeof query !== 'string' || !query.trim() || query.length > 200) {
    return Response.json({ error: 'Podaj zapytanie o długości do 200 znaków.' }, { status: 400 });
  }

  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  let country: (typeof countries)[keyof typeof countries] | undefined;
  const commodityTerms = new Set<string>();
  const nameWords: string[] = [];
  for (const word of words) {
    const token = normalize(word);
    const countryKey = countryAliases[token];
    if (countryKey) country = countries[countryKey];
    else if (commodities[token]) commodities[token].forEach((value) => commodityTerms.add(value));
    else if (!ignored.has(token)) nameWords.push(word);
  }
  const name = nameWords.join(' ') || null;
  if (!country && commodityTerms.size === 0 && !name) {
    return Response.json({ error: 'Podaj kraj, surowiec lub nazwę złoża.' }, { status: 400 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return Response.json({ error: 'Baza PostGIS jest niedostępna.' }, { status: 503 });

  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/search_sprytolupa_features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ p_country: country?.name ?? null, p_commodities: commodityTerms.size ? [...commodityTerms] : null, p_name: name }),
      cache: 'no-store',
      signal: request.signal,
    });
    if (!response.ok) return Response.json({ error: 'Wyszukiwanie PostGIS jest niedostępne.' }, { status: 503 });
    const matches: Match[] = await response.json();
    const first = matches[0];
    const target = country && !commodityTerms.size && !name
      ? { lng: country.lng, lat: country.lat, zoom: 6 }
      : first ? { lng: first.lng, lat: first.lat, zoom: 10 } : null;
    const suggestedCommodities = [...new Set(matches.flatMap((match) =>
      (match.commodity ?? '').split(/[,;|]/).map((value) => value.trim()).filter(Boolean),
    ))].slice(0, 4);
    return Response.json({
      matches,
      target,
      summary: `Znaleziono ${matches.length} ${matches.length === 1 ? 'złoże' : matches.length >= 2 && matches.length <= 4 ? 'złoża' : 'złóż'}${country ? ` · ${country.label}` : ''}`,
      suggestedCommodities,
    });
  } catch {
    return Response.json({ error: 'Wyszukiwanie PostGIS jest niedostępne.' }, { status: 503 });
  }
}