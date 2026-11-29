import { z } from "zod";

const macrostratSchema = z.array(z.object({
  name: z.string().nullable(),
  lith: z.string().nullable(),
  t_int_name: z.string().nullable(),
  b_int_name: z.string().nullable(),
  environ: z.string().nullable(),
}));

const nasaSchema = z.object({
  start: z.string(),
  end: z.string(),
  units: z.object({ T2M: z.string(), ALLSKY_SFC_SW_DWN: z.string(), WS10M: z.string() }),
  daily: z.object({
    T2M: z.record(z.number()),
    ALLSKY_SFC_SW_DWN: z.record(z.number()),
    WS10M: z.record(z.number()),
  }),
});

export const scienceSourcesSchema = z.object({
  macrostrat: macrostratSchema.nullable(),
  nasa: nasaSchema.nullable(),
});
export type ScienceSources = z.infer<typeof scienceSourcesSchema>;

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export async function fetchMacrostrat(lat: number, lng: number, signal: AbortSignal): Promise<ScienceSources["macrostrat"]> {
  const raw = z.object({
    success: z.object({
      data: z.array(z.object({
        name: z.string().nullish(),
        lith: z.string().nullish(),
        t_int_name: z.string().nullish(),
        b_int_name: z.string().nullish(),
        environ: z.string().nullish(),
      })),
    }),
  }).parse(await fetchJson(`https://macrostrat.org/api/v2/geologic_units/map?lat=${lat}&lng=${lng}`, signal));
  return raw.success.data.map((unit) => ({
    name: unit.name || null,
    lith: unit.lith || null,
    t_int_name: unit.t_int_name || null,
    b_int_name: unit.b_int_name || null,
    environ: unit.environ || null,
  }));
}

export async function fetchNasa(lat: number, lng: number, signal: AbortSignal): Promise<ScienceSources["nasa"]> {
  const date = (daysAgo: number) => {
    const value = new Date(Date.now() - daysAgo * 86_400_000);
    return value.toISOString().slice(0, 10).replace(/-/g, "");
  };
  const start = date(45);
  const end = date(7);
  const parameters = "T2M,ALLSKY_SFC_SW_DWN,WS10M";
  const raw = z.object({
    properties: z.object({ parameter: z.object({
      T2M: z.record(z.number()),
      ALLSKY_SFC_SW_DWN: z.record(z.number()),
      WS10M: z.record(z.number()),
    }) }),
    header: z.object({ fill_value: z.number(), start: z.string(), end: z.string() }),
    parameters: z.object({
      T2M: z.object({ units: z.string() }),
      ALLSKY_SFC_SW_DWN: z.object({ units: z.string() }),
      WS10M: z.object({ units: z.string() }),
    }),
  }).parse(await fetchJson(`https://power.larc.nasa.gov/api/temporal/daily/point?parameters=${parameters}&community=RE&longitude=${lng}&latitude=${lat}&start=${start}&end=${end}&format=JSON`, signal));
  const clean = (values: Record<string, number>) => Object.fromEntries(
    Object.entries(values).filter(([, value]) => Number.isFinite(value) && value !== raw.header.fill_value),
  );
  const daily = {
    T2M: clean(raw.properties.parameter.T2M),
    ALLSKY_SFC_SW_DWN: clean(raw.properties.parameter.ALLSKY_SFC_SW_DWN),
    WS10M: clean(raw.properties.parameter.WS10M),
  };
  if (Object.values(daily).every((values) => Object.keys(values).length === 0)) throw new Error("NASA POWER: brak dostępnych danych");
  return {
    start: raw.header.start,
    end: raw.header.end,
    units: {
      T2M: raw.parameters.T2M.units,
      ALLSKY_SFC_SW_DWN: raw.parameters.ALLSKY_SFC_SW_DWN.units,
      WS10M: raw.parameters.WS10M.units,
    },
    daily,
  };
}

export async function collectScienceSources(
  lat: number,
  lng: number,
  signal: AbortSignal,
  supplied: Partial<ScienceSources> = {},
): Promise<ScienceSources> {
  const sourceSignal = AbortSignal.any([signal, AbortSignal.timeout(1_500)]);
  const results = await Promise.allSettled([
    supplied.macrostrat !== undefined ? Promise.resolve(supplied.macrostrat) : fetchMacrostrat(lat, lng, sourceSignal),
    supplied.nasa !== undefined ? Promise.resolve(supplied.nasa) : fetchNasa(lat, lng, sourceSignal),
  ] as const);
  if (results[0].status === "rejected") console.error("Nie udało się pobrać danych Macrostrat:", results[0].reason);
  if (results[1].status === "rejected") console.error("Nie udało się pobrać danych NASA POWER:", results[1].reason);
  return {
    macrostrat: results[0].status === "fulfilled" ? results[0].value : null,
    nasa: results[1].status === "fulfilled" ? results[1].value : null,
  };
}
