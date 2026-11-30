import ee from "@google/earthengine";
import { NextResponse } from "next/server";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const requestSchema = z.object({
  layerType: z.enum(["macrostrat", "alphaearth_similarity", "sentinel2_minerals", "landsat9_thermal"]),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});

const macrostrat = {
  tileUrl: "https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png",
  title: "Geologia Macrostrat",
  legend: [{ color: "transparent", label: "Kolory formacji zależą od źródłowej mapy geologicznej" }],
  source: "Macrostrat Global Geology",
  note: "Kolory i szczegółowość zależą od mapy źródłowej; nie oznaczają potwierdzonych złóż.",
};

let initialization: Promise<void> | null = null;
function initializeEarthEngine(key: { client_email: string; private_key: string }, project: string): Promise<void> {
  if (!initialization) {
    initialization = new Promise<void>((resolve, reject) => {
      ee.data.authenticateViaPrivateKey(key, () => {
        ee.initialize(null, null, resolve, (error) => reject(new Error(String(error))), null, project);
      }, (error) => reject(new Error(String(error))));
    }).catch((error: unknown) => {
      initialization = null;
      throw error;
    });
  }
  return initialization;
}

function mapUrl(image: ReturnType<typeof ee.Image.constant>, options: { min: number | number[]; max: number | number[]; palette?: string[] }): Promise<string> {
  return new Promise((resolve, reject) => {
    image.getMapId(options, (result, error) => {
      if (error || !result?.urlFormat) reject(new Error(error || "Brak adresu kafelków Earth Engine."));
      else resolve(result.urlFormat);
    });
  });
}

export async function POST(request: Request) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: "Podaj prawidłową warstwę i współrzędne." }, { status: 400 });
  const { layerType, lat, lng } = parsed.data;
  if (layerType === "macrostrat") return NextResponse.json(macrostrat);

  const credentials = process.env.GEE_SERVICE_ACCOUNT_JSON?.trim();
  if (!credentials) {
    return NextResponse.json({
      ...macrostrat,
      requiresGeeSetup: true,
      note: "Brak GEE_SERVICE_ACCOUNT_JSON. Wyświetlono geologię Macrostrat zamiast wybranej warstwy.",
    });
  }
  const project = process.env.GEE_PROJECT_ID?.trim();
  if (!project) return NextResponse.json({ error: "Brak GEE_PROJECT_ID na serwerze." }, { status: 503 });

  try {
    let parsedCredentials: unknown;
    try {
      parsedCredentials = JSON.parse(credentials);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const position = message.match(/position \d+(?: \(line \d+ column \d+\))?/i)?.[0];
      throw new Error(`Nieprawidłowy JSON GEE_SERVICE_ACCOUNT_JSON${position ? `: ${position}` : "."}`);
    }
    const key = z.object({ client_email: z.string().email(), private_key: z.string().min(1) }).parse(parsedCredentials);
    key.private_key = key.private_key.replace(/\\n/g, "\n");
    await initializeEarthEngine(key, project);
    const end = new Date();
    const start = new Date(end);
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    const startDate = start.toISOString().slice(0, 10);
    const endDate = end.toISOString().slice(0, 10);

    if (layerType === "alphaearth_similarity") {
      const bands = Array.from({ length: 64 }, (_, index) => `A${String(index).padStart(2, "0")}`);
      const image = ee.ImageCollection("GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL")
        .filterDate("2024-01-01", "2025-01-01").mosaic().select(bands);
      const sample = await new Promise<Record<string, number | null>>((resolve, reject) => {
        image.reduceRegion({ reducer: ee.Reducer.first(), geometry: ee.Geometry.Point([lng, lat]), scale: 10 })
          .evaluate((result, error) => {
            if (error || !result) reject(new Error(error || "Brak embeddingu w wybranym punkcie."));
            else resolve(result);
          });
      });
      const values = z.array(z.number().finite()).length(64).safeParse(bands.map((band) => sample[band]));
      if (!values.success) {
        return NextResponse.json({ error: "Brak pełnego embeddingu AlphaEarth w środku mapy." }, { status: 422 });
      }
      const vector = values.data;
      const norm = Math.hypot(...vector);
      if (!norm) return NextResponse.json({ error: "Embedding w środku mapy ma zerową długość." }, { status: 422 });
      const reference = ee.Image.constant(vector.map((value) => value / norm)).rename(bands);
      const pixelNorm = image.multiply(image).reduce(ee.Reducer.sum()).sqrt();
      const similarity = image.multiply(reference).reduce(ee.Reducer.sum()).divide(pixelNorm).updateMask(pixelNorm.gt(0));
      const palette = ["#0f172a", "#06b6d4", "#f59e0b", "#ef4444", "#ffffff"];
      return NextResponse.json({
        tileUrl: await mapUrl(similarity, { min: 0.65, max: 0.98, palette }),
        title: "AlphaEarth 10×10m — podobieństwo", source: "Google Earth Engine / AlphaEarth Foundations 2024",
        legend: palette.map((color, i) => ({ color, label: ["0,65", "0,73", "0,82", "0,90", "0,98"][i] })),
        note: "Podobieństwo do piksela w środku mapy, nie potwierdzenie występowania złóż.",
      });
    }

    if (layerType === "sentinel2_minerals") {
      const image = ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
        .filterDate(startDate, endDate).filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 15)).median();
      const rgb = image.select("B11").divide(image.select("B12")).rename("clay")
        .addBands(image.select("B4").divide(image.select("B2")).rename("iron"))
        .addBands(image.select("B11").divide(image.select("B8")).rename("rock"));
      return NextResponse.json({
        tileUrl: await mapUrl(rgb, { min: [0.5, 0.5, 0.5], max: [2, 3, 2] }),
        title: "Minerały Sentinel-2", source: "Google Earth Engine / Sentinel-2 SR Harmonized",
        legend: [{ color: "#ff0000", label: "R: B11/B12 — minerały ilaste" }, { color: "#00ff00", label: "G: B4/B2 — tlenki żelaza" }, { color: "#0000ff", label: "B: B11/B8 — odsłonięte skały" }],
        note: "Kompozycja wskaźnikowa, nie identyfikacja minerałów ani potwierdzenie złóż; możliwe chmury i artefakty.",
      });
    }

    const thermal = ee.ImageCollection("LANDSAT/LC09/C02/T1_L2")
      .filterDate(startDate, endDate).filter(ee.Filter.lt("CLOUD_COVER", 15)).select("ST_B10").median();
    const celsius = thermal.updateMask(thermal.gt(0)).multiply(0.00341802).add(149).add(-273.15);
    const palette = ["#1e1b4b", "#0ea5e9", "#facc15", "#f97316", "#dc2626"];
    return NextResponse.json({
      tileUrl: await mapUrl(celsius, { min: 0, max: 50, palette }),
      title: "Termika Landsat-9", source: "Google Earth Engine / Landsat 9 Collection 2 Level 2",
      legend: palette.map((color, i) => ({ color, label: `${i * 12.5}°C` })),
      note: "Mediana temperatury powierzchni z ostatniego roku; nie jest bezpośrednim pomiarem temperatury podłoża.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Nie udało się wygenerować warstwy Earth Engine:", message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
