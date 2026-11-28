import { NextResponse } from "next/server";

export type RouteMode = "DRIVE" | "WALK" | "BICYCLE";
export type RouteResult = { distanceMeters: number; durationSeconds: number; encodedPolyline: string };

type Point = { lat: number; lng: number };
type RoutesResponse = {
  routes?: Array<{ distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }>;
};

function validPoint(value: unknown): value is Point {
  if (!value || typeof value !== "object" || !("lat" in value) || !("lng" in value)) return false;
  return typeof value.lat === "number" && Number.isFinite(value.lat) && value.lat >= -90 && value.lat <= 90
    && typeof value.lng === "number" && Number.isFinite(value.lng) && value.lng >= -180 && value.lng <= 180;
}

function waypoint(point: unknown, address: unknown) {
  if (address !== undefined) {
    return typeof address === "string" && address.trim() && address.length <= 500
      ? { address: address.trim() } : null;
  }
  return validPoint(point) ? { location: { latLng: { latitude: point.lat, longitude: point.lng } } } : null;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Nieprawidłowe dane." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !("mode" in body)
      || (body.mode !== "DRIVE" && body.mode !== "WALK" && body.mode !== "BICYCLE")) {
    return NextResponse.json({ error: "Nieprawidłowa trasa." }, { status: 400 });
  }
  const origin = waypoint("origin" in body ? body.origin : undefined, "originAddress" in body ? body.originAddress : undefined);
  const destination = waypoint("destination" in body ? body.destination : undefined, "destinationAddress" in body ? body.destinationAddress : undefined);
  if (!origin || !destination) return NextResponse.json({ error: "Nieprawidłowa trasa." }, { status: 400 });

  const key = process.env.GOOGLE_MAPS_SERVER_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  if (!key) {
    console.error("Brak klucza Google Maps do Routes API.");
    return NextResponse.json({ error: "Wyznaczanie trasy jest niedostępne." }, { status: 503 });
  }

  const mode = body.mode;
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
      },
      body: JSON.stringify({ origin, destination, travelMode: mode }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = await response.json() as RoutesResponse;
    const route = data.routes?.[0];
    if (!route) return NextResponse.json({ error: "Nie znaleziono trasy." }, { status: 404 });
    if (typeof route.distanceMeters !== "number" || !Number.isFinite(route.distanceMeters) || route.distanceMeters < 0 ||
        typeof route.duration !== "string" || !/^\d+(?:\.\d+)?s$/.test(route.duration) ||
        typeof route.polyline?.encodedPolyline !== "string" || !route.polyline.encodedPolyline) {
      throw new Error("Nieprawidłowe dane trasy.");
    }
    const seconds = Number(route.duration.slice(0, -1));
    if (!Number.isFinite(seconds)) throw new Error("Nieprawidłowy czas trasy.");
    return NextResponse.json({ distanceMeters: route.distanceMeters, durationSeconds: seconds, encodedPolyline: route.polyline.encodedPolyline } satisfies RouteResult);
  } catch (error) {
    console.error(`Routes API (${mode}):`, error);
    return NextResponse.json({ error: "Nie udało się wyznaczyć trasy." }, { status: 502 });
  }
}
