"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { setOptions } from "@googlemaps/js-api-loader";
import type { GeoLayer, GeoLayerMarker } from "@/lib/geo-layer";

export type MapPoint = { lat: number; lng: number };
export type MapScanTarget = MapPoint & {
  range: number;
  surgeScore: "SURGE" | "SCAN";
};
export type MapPlace = {
  name: string;
  address: string | null;
  phone: string | null;
  website: string | null;
  category: string | null;
  rating: number | null;
  ratingCount: number | null;
  hours: string[];
  photo: string | null;
  photoAuthors: string[];
  attributions: string[];
  location: MapPoint | null;
};
export type NearbyPlace = {
  id: string;
  name: string;
  category: string | null;
  rating: number | null;
  location: MapPoint | null;
};
export type PropertyMapHandle = {
  searchNearby: (point: MapPoint) => Promise<NearbyPlace[]>;
  searchNearest: (point: MapPoint) => Promise<MapPlace | null>;
  flyToPoint: (point: MapPoint, range?: number) => void;
  openPlace: (id: string) => void;
  orbit: (point: MapPoint) => void;
  getCenter: () => MapPoint;
  getScanTarget: () => MapScanTarget;
  drawRoute: (encodedPolyline: string) => Promise<void>;
  clearRoute: () => void;
  drawGeoLayer: (layer: GeoLayer) => void;
  clearGeoLayer: () => void;
};

const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
const DEFAULT_CENTER = { lat: 50.967, lng: 16.615 };
const PLACE_FIELDS = ["displayName", "formattedAddress", "nationalPhoneNumber", "websiteURI", "regularOpeningHours", "photos", "location", "rating", "userRatingCount", "primaryTypeDisplayName", "attributions"];
let loaderConfigured = false;

const PIN_STYLES: Record<string, { background: string; glyph: string }> = {
  restaurant: { background: "#f97316", glyph: "R" },
  cafe: { background: "#b45309", glyph: "K" },
  school: { background: "#2563eb", glyph: "E" },
  pharmacy: { background: "#dc2626", glyph: "+" },
  supermarket: { background: "#16a34a", glyph: "S" },
  park: { background: "#15803d", glyph: "P" },
  tourist_attraction: { background: "#7c3aed", glyph: "A" },
};

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

type Props = {
  onMapError: (error: string | null) => void;
  onPoint: (point: MapScanTarget, approximate: boolean) => void;
  onPlaceLoading: () => void;
  onPlace: (place: MapPlace, target: MapScanTarget) => void;
  onLiveScan: (point: MapScanTarget) => void;
  onLayerMarker: (marker: GeoLayerMarker) => void;
};

export const BiomimeticPropertyMap = forwardRef<PropertyMapHandle, Props>(function BiomimeticPropertyMap(props, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const controls = useRef<PropertyMapHandle | null>(null);

  useImperativeHandle(ref, () => ({
    searchNearby: async (point) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      return controls.current.searchNearby(point);
    },
    searchNearest: async (point) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      return controls.current.searchNearest(point);
    },
    flyToPoint: (point, range) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      controls.current.flyToPoint(point, range);
    },
    openPlace: (id) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      controls.current.openPlace(id);
    },
    orbit: (point) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      controls.current.orbit(point);
    },
    getCenter: () => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      return controls.current.getCenter();
    },
    getScanTarget: () => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      return controls.current.getScanTarget();
    },
    drawRoute: async (encodedPolyline) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      await controls.current.drawRoute(encodedPolyline);
    },
    clearRoute: () => controls.current?.clearRoute(),
    drawGeoLayer: (layer) => {
      if (!controls.current) throw new Error("Mapa 3D nie jest dostępna.");
      controls.current.drawGeoLayer(layer);
    },
    clearGeoLayer: () => controls.current?.clearGeoLayer(),
  }), []);

  useEffect(() => {
    if (!apiKey) {
      callbacks.current.onMapError("Google Maps wymaga klucza API. Dodaj NEXT_PUBLIC_GOOGLE_MAPS_API_KEY do konfiguracji i uruchom aplikację ponownie.");
      return;
    }

    let cancelled = false;
    let map: google.maps.Map | null = null;
    let map3d: google.maps.maps3d.Map3DElement | null = null;
    let cleanup = () => {};

    async function initialize() {
      try {
        if (!loaderConfigured) {
          setOptions({ key: apiKey, v: "beta", language: "pl", region: "PL" });
          loaderConfigured = true;
        }
        const { Map3DElement, MapMode, Marker3DInteractiveElement, Polygon3DElement, Polyline3DElement } = await google.maps.importLibrary("maps3d");
        const { PinElement } = await google.maps.importLibrary("marker");
        if (cancelled || !containerRef.current) return;
        const element = new Map3DElement({
          center: DEFAULT_CENTER, mode: MapMode.HYBRID, defaultUIHidden: false,
          tilt: 60, heading: 20, range: 1000,
        });
        map3d = element;
        element.style.display = "block";
        element.style.width = "100%";
        element.style.height = "100%";
        containerRef.current.append(element);

        let nearbyMarkers: google.maps.maps3d.Marker3DInteractiveElement[] = [];
        let nearbyPlaces = new Map<string, google.maps.places.Place>();
        let pointMarker: google.maps.maps3d.Marker3DInteractiveElement | null = null;
        let routeLine: google.maps.maps3d.Polyline3DElement | null = null;
        let layerElements: HTMLElement[] = [];
        let routeGeneration = 0;
        let selection = 0;
        let search = 0;
        let scanSearch = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let pointer: { id: number; x: number; y: number } | null = null;
        let suppressClickUntil = 0;
        let suppressLiveScanUntil = 0;
        let prevRange = 1000;
        let prevTime = performance.now();
        let surgeUntil = 0;

        const cancelPress = () => {
          if (timer) clearTimeout(timer);
          timer = null;
          pointer = null;
        };
        const placeData = (place: google.maps.places.Place): MapPlace => {
          const photo = place.photos?.[0];
          return {
            name: place.displayName || "Miejsce",
            address: place.formattedAddress ?? null,
            phone: place.nationalPhoneNumber ?? null,
            website: place.websiteURI ?? null,
            category: place.primaryTypeDisplayName ?? null,
            rating: place.rating ?? null,
            ratingCount: place.userRatingCount ?? null,
            hours: place.regularOpeningHours?.weekdayDescriptions ?? [],
            photo: photo?.getURI({ maxWidth: 800 }) ?? null,
            photoAuthors: photo?.authorAttributions.map((author) => author.displayName) ?? [],
            attributions: place.attributions?.flatMap((attribution) => attribution.provider ? [attribution.provider] : []) ?? [],
            location: place.location ? { lat: place.location.lat(), lng: place.location.lng() } : null,
          };
        };
        const cameraRange = () => {
          const range = element.range;
          return typeof range === "number" && Number.isFinite(range) && range > 0 ? range : 1000;
        };
        const flyTo = (point: MapPoint, requestedRange?: number) => {
          const range = requestedRange && Number.isFinite(requestedRange) && requestedRange > 0
            ? requestedRange
            : cameraRange();
          const tilt = typeof element.tilt === "number" && Number.isFinite(element.tilt) ? element.tilt : 60;
          const heading = typeof element.heading === "number" && Number.isFinite(element.heading) ? element.heading : 20;
          suppressLiveScanUntil = Date.now() + 800;
          element.flyCameraTo({
            endCamera: { center: { ...point, altitude: 0 }, range, tilt, heading },
            durationMillis: 600,
          });
          return range;
        };
        const selectPoint = (point: MapPoint, approximate: boolean, surgeScore: "SURGE" | "SCAN" = "SURGE") => {
          selection++;
          search++;
          pointMarker?.remove();
          pointMarker = new Marker3DInteractiveElement({
            position: { ...point, altitude: 0 }, altitudeMode: "CLAMP_TO_GROUND", extruded: false,
            label: "Wybrany punkt", title: "Wybrany punkt",
          });
          const marker = pointMarker;
          marker.addEventListener("gmp-click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            selectPoint(point, approximate);
          });
          element.append(marker);
          if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            marker.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 700, iterations: 3, direction: "alternate" });
          }
          const range = flyTo(point);
          callbacks.current.onPoint({ ...point, range, surgeScore }, approximate);
        };
        const selectCenter = () => {
          const center = element.center;
          if (!center) {
            callbacks.current.onMapError("Nie udało się ustalić środka mapy. Kliknij punkt na mapie.");
            return;
          }
          selectPoint({ lat: center.lat, lng: center.lng }, true, "SCAN");
        };
        const openPlace = async (id: string, tappedPoint: MapPoint | null = null) => {
          const request = ++selection;
          callbacks.current.onPlaceLoading();
          try {
            if (tappedPoint) {
              const range = flyTo(tappedPoint);
              callbacks.current.onPoint({ ...tappedPoint, range, surgeScore: "SURGE" }, false);
            }
            let place = nearbyPlaces.get(id);
            if (!place) {
              const { Place } = await google.maps.importLibrary("places");
              place = new Place({ id });
              await place.fetchFields({ fields: PLACE_FIELDS });
            }
            if (cancelled || request !== selection) return;
            const location = place.location ? { lat: place.location.lat(), lng: place.location.lng() } : null;
            const target = tappedPoint ?? location;
            if (!target) throw new Error("Miejsce nie ma współrzędnych.");
            const range = flyTo(target);
            callbacks.current.onPlace(placeData(place), { ...target, range, surgeScore: "SURGE" });
          } catch (error) {
            console.error("Nie udało się pobrać szczegółów miejsca:", error);
            if (!cancelled && request === selection) callbacks.current.onMapError("Nie udało się pobrać szczegółów miejsca. Sprawdź dostęp do Places API (New).");
          }
        };
        const searchNearby = async (point: MapPoint) => {
          const request = ++search;
          const { Place } = await google.maps.importLibrary("places");
          const { places } = await Place.searchNearby({
            fields: [...PLACE_FIELDS, "id", "primaryType", "types"],
            locationRestriction: { center: point, radius: 2000 },
            maxResultCount: 20,
            includedTypes: ["restaurant", "bar", "cafe", "park", "marina", "beach", "campground", "tourist_attraction", "sports_complex", "supermarket", "convenience_store", "school", "pharmacy", "parking", "lodging", "store", "beauty_salon"],
            language: "pl",
          });
          if (cancelled || request !== search) return [];
          nearbyMarkers.forEach((marker) => marker.remove());
          nearbyPlaces = new Map(places.map((place) => [place.id, place]));
          nearbyMarkers = places.flatMap((place) => {
            if (!place.id || !place.location) return [];
            const label = place.displayName || "Miejsce";
            const type = [place.primaryType, ...(place.types ?? [])].find((value) => value && PIN_STYLES[value]);
            const style = (type && PIN_STYLES[type]) || { background: "#64748b", glyph: "M" };
            const marker = new Marker3DInteractiveElement({
              position: { lat: place.location.lat(), lng: place.location.lng(), altitude: 0 },
              altitudeMode: "CLAMP_TO_GROUND",
              extruded: false,
              label,
              title: `${label}${place.rating != null ? ` · ★ ${place.rating}` : ""}`,
              sizePreserved: true,
              collisionBehavior: "REQUIRED_AND_HIDES_OPTIONAL",
            });
            marker.append(new PinElement({
              background: style.background,
              borderColor: "#ffffff",
              glyphColor: "#ffffff",
              glyphText: style.glyph,
              scale: 1.1,
            }));
            marker.addEventListener("gmp-click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              void openPlace(place.id);
            });
            element.append(marker);
            return [marker];
          });
          return places.map((place) => ({
            id: place.id,
            name: place.displayName || "Miejsce",
            category: place.primaryTypeDisplayName ?? null,
            rating: place.rating ?? null,
            location: place.location ? { lat: place.location.lat(), lng: place.location.lng() } : null,
          }));
        };
        const searchNearest = async (point: MapPoint) => {
          const request = ++scanSearch;
          const { Place } = await google.maps.importLibrary("places");
          const { places } = await Place.searchNearby({
            fields: [...PLACE_FIELDS, "id", "primaryType", "types"],
            locationRestriction: { center: point, radius: 300 },
            maxResultCount: 20,
            language: "pl",
          });
          if (cancelled || request !== scanSearch) return null;
          const nearest = places
            .filter((place) => place.location)
            .sort((first, second) => {
              const distance = (place: google.maps.places.Place) => (
                (place.location!.lat() - point.lat) ** 2 + (place.location!.lng() - point.lng) ** 2
              );
              return distance(first) - distance(second);
            })[0];
          if (!nearest) return null;
          nearbyPlaces.set(nearest.id, nearest);
          return placeData(nearest);
        };
        const scheduleLiveScan = () => {
          const now = performance.now();
          const range = cameraRange();
          const elapsed = now - prevTime;
          if (elapsed >= 100) {
            const deltaRange = prevRange - range;
            if (deltaRange > 0 && deltaRange / prevRange / (elapsed / 1000) >= 0.5) {
              surgeUntil = now + 800;
            }
            prevRange = range;
            prevTime = now;
          }
          if (Date.now() < suppressLiveScanUntil) return;
          const center = element.center;
          if (center) {
            callbacks.current.onLiveScan({
              lat: center.lat,
              lng: center.lng,
              range,
              surgeScore: now < surgeUntil ? "SURGE" : "SCAN",
            });
          }
        };
        const clearGeoLayer = () => {
          layerElements.forEach((overlay) => overlay.remove());
          layerElements = [];
        };
        const drawGeoLayer = (layer: GeoLayer) => {
          clearGeoLayer();
          const colorWithAlpha = (color: string, alpha: number) => {
            const red = Number.parseInt(color.slice(1, 3), 16);
            const green = Number.parseInt(color.slice(3, 5), 16);
            const blue = Number.parseInt(color.slice(5, 7), 16);
            return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
          };
          for (const zone of layer.zones) {
            const latitudeRadius = zone.radiusKm / 111.32;
            const longitudeRadius = latitudeRadius / Math.max(0.1, Math.cos(zone.center.lat * Math.PI / 180));
            const path = Array.from({ length: 48 }, (_, index) => {
              const angle = (index / 48) * Math.PI * 2;
              return {
                lat: zone.center.lat + Math.sin(angle) * latitudeRadius,
                lng: zone.center.lng + Math.cos(angle) * longitudeRadius,
                altitude: 0,
              };
            });
            const polygon = new Polygon3DElement({
              path,
              altitudeMode: "CLAMP_TO_GROUND",
              fillColor: colorWithAlpha(zone.color, 0.28),
              strokeColor: zone.color,
              strokeWidth: 3,
              geodesic: true,
              drawsOccludedSegments: true,
            });
            element.append(polygon);
            layerElements.push(polygon);
          }
          for (const corridor of layer.corridors) {
            const line = new Polyline3DElement({
              path: corridor.points.map((point) => ({ ...point, altitude: 0 })),
              altitudeMode: "CLAMP_TO_GROUND",
              strokeColor: corridor.color,
              strokeWidth: 4,
              drawsOccludedSegments: true,
            });
            element.append(line);
            layerElements.push(line);
          }
          for (const markerData of layer.markers) {
            const markerColor = markerData.category === "Kopalnia" ? "#ef4444"
              : markerData.category === "Złoże" ? "#f59e0b" : "#06b6d4";
            const marker = new Marker3DInteractiveElement({
              position: { lat: markerData.lat, lng: markerData.lng, altitude: 0 },
              altitudeMode: "CLAMP_TO_GROUND",
              extruded: false,
              label: markerData.name,
              title: `${markerData.name}${markerData.probability == null ? "" : ` · ${markerData.probability}%`}`,
              sizePreserved: true,
              collisionBehavior: "REQUIRED_AND_HIDES_OPTIONAL",
            });
            marker.append(new PinElement({
              background: markerColor,
              borderColor: "#ffffff",
              glyphColor: "#ffffff",
              glyphText: markerData.category === "Kopalnia" ? "K" : markerData.category === "Złoże" ? "Z" : "A",
              scale: 1.15,
            }));
            marker.addEventListener("gmp-click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              callbacks.current.onLayerMarker(markerData);
            });
            element.append(marker);
            layerElements.push(marker);
          }
        };
        controls.current = {
          searchNearby,
          searchNearest,
          flyToPoint: (point, requestedRange) => {
            const range = flyTo(point, requestedRange);
            callbacks.current.onPoint({ ...point, range, surgeScore: "SURGE" }, false);
          },
          openPlace: (id) => { void openPlace(id); },
          orbit: (point) => element.flyCameraAround({ camera: { center: point, tilt: 60, range: 700 }, durationMillis: 20000, repeatCount: 1 }),
          getCenter: () => {
            const center = element.center;
            if (!center) throw new Error("Nie udało się ustalić środka mapy.");
            return { lat: center.lat, lng: center.lng };
          },
          getScanTarget: () => {
            const center = element.center;
            if (!center) throw new Error("Nie udało się ustalić środka mapy.");
            return { lat: center.lat, lng: center.lng, range: cameraRange(), surgeScore: "SCAN" };
          },
          drawRoute: async (encodedPolyline) => {
            const generation = ++routeGeneration;
            const { encoding } = await google.maps.importLibrary("geometry");
            const coordinates = encoding.decodePath(encodedPolyline).map((point) => ({
              lat: point.lat(), lng: point.lng(), altitude: 4,
            }));
            if (coordinates.length < 2) throw new Error("Nieprawidłowa linia trasy.");
            if (cancelled || generation !== routeGeneration) return;
            routeLine?.remove();
            routeLine = new Polyline3DElement({
              path: coordinates, altitudeMode: "CLAMP_TO_GROUND", strokeColor: "#1a73e8", strokeWidth: 8,
            });
            element.append(routeLine);
          },
          clearRoute: () => {
            routeGeneration++;
            routeLine?.remove();
            routeLine = null;
          },
          drawGeoLayer,
          clearGeoLayer,
        };

        const onMapClick = (event: google.maps.maps3d.LocationClickEvent | google.maps.maps3d.PlaceClickEvent) => {
          const poiEvent = event as google.maps.maps3d.LocationClickEvent & {
            placeId?: string;
            fetchPlace?: () => Promise<google.maps.places.Place>;
          };
          if (poiEvent.placeId || poiEvent.fetchPlace) {
            event.preventDefault();
            event.stopPropagation();
            if (Date.now() < suppressClickUntil) return;
            const tappedPoint = event.position
              ? { lat: event.position.lat, lng: event.position.lng }
              : null;
            if (poiEvent.placeId) void openPlace(poiEvent.placeId, tappedPoint);
            else if (poiEvent.fetchPlace) {
              const request = ++selection;
              callbacks.current.onPlaceLoading();
              if (tappedPoint) {
                const range = flyTo(tappedPoint);
                callbacks.current.onPoint({ ...tappedPoint, range, surgeScore: "SURGE" }, false);
              }
              void poiEvent.fetchPlace().then((place) => {
                if (!cancelled && request === selection) void openPlace(place.id, tappedPoint);
              }).catch((error: unknown) => {
                console.error("Nie udało się rozpoznać miejsca:", error);
                if (!cancelled && request === selection) callbacks.current.onMapError("Nie udało się rozpoznać miejsca.");
              });
            }
            return;
          }
          if (Date.now() < suppressClickUntil) return;
          if (event.position) selectPoint({ lat: event.position.lat, lng: event.position.lng }, false);
        };
        const onPointerDown = (event: PointerEvent) => {
          if (!event.isPrimary) {
            cancelPress();
            return;
          }
          if (event.button !== 0 || event.composedPath().some((item) => item instanceof Marker3DInteractiveElement || item instanceof HTMLButtonElement || item instanceof HTMLAnchorElement)) return;
          cancelPress();
          pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
          timer = setTimeout(() => {
            pointer = null;
            timer = null;
            suppressClickUntil = Date.now() + 1000;
            selectCenter();
          }, 550);
        };
        const onPointerMove = (event: PointerEvent) => {
          if (pointer?.id === event.pointerId && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 10) cancelPress();
        };
        const onPointerEnd = (event: PointerEvent) => {
          if (pointer?.id === event.pointerId) cancelPress();
        };
        const onContextMenu = (event: MouseEvent) => {
          event.preventDefault();
          cancelPress();
          if (Date.now() < suppressClickUntil) return;
          suppressClickUntil = Date.now() + 1000;
          selectCenter();
        };
        const onMap3DError = (event: Event) => {
          console.error("Błąd widoku 3D Google Maps:", event);
          callbacks.current.onMapError("Wystąpił błąd mapy 3D. Sprawdź dostęp do Google Maps API i połączenie.");
        };
        element.addEventListener("gmp-click", onMapClick);
        element.addEventListener("gmp-error", onMap3DError);
        element.addEventListener("gmp-centerchange", scheduleLiveScan);
        element.addEventListener("gmp-rangechange", scheduleLiveScan);
        element.addEventListener("idle", scheduleLiveScan);
        element.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("pointermove", onPointerMove, true);
        window.addEventListener("pointerup", onPointerEnd);
        window.addEventListener("pointercancel", onPointerEnd);
        element.addEventListener("contextmenu", onContextMenu, true);
        cleanup = () => {
          cancelPress();
          scanSearch++;
          routeGeneration++;
          routeLine?.remove();
          clearGeoLayer();
          element.removeEventListener("gmp-click", onMapClick);
          element.removeEventListener("gmp-error", onMap3DError);
          element.removeEventListener("gmp-centerchange", scheduleLiveScan);
          element.removeEventListener("gmp-rangechange", scheduleLiveScan);
          element.removeEventListener("idle", scheduleLiveScan);
          element.removeEventListener("pointerdown", onPointerDown, true);
          window.removeEventListener("pointermove", onPointerMove, true);
          window.removeEventListener("pointerup", onPointerEnd);
          window.removeEventListener("pointercancel", onPointerEnd);
          element.removeEventListener("contextmenu", onContextMenu, true);
          controls.current = null;
        };
        void searchNearby(DEFAULT_CENTER).catch((error: unknown) => {
          console.error("Nie udało się pobrać miejsc w pobliżu:", error);
          if (!cancelled) callbacks.current.onMapError(`Diagnostyka Places: ${errorDetail(error)}`);
        });
        scheduleLiveScan();
      } catch (error) {
        console.error("Nie udało się załadować widoku 3D Google Maps:", error);
        if (cancelled || !containerRef.current) return;
        try {
          const { Map } = await google.maps.importLibrary("maps");
          if (cancelled || !containerRef.current) return;
          map = new Map(containerRef.current, {
            center: DEFAULT_CENTER, zoom: 14, mapTypeId: "hybrid", tilt: 45, heading: 20,
            renderingType: google.maps.RenderingType.VECTOR, tiltInteractionEnabled: true,
            headingInteractionEnabled: true, disableDefaultUI: false, mapTypeControl: false,
          });
          map.addListener("click", (event: google.maps.MapMouseEvent & { placeId?: string }) => {
            if (event.placeId) event.stop();
          });
          callbacks.current.onMapError("Widok 3D jest niedostępny. Wyświetlono mapę 2D.");
        } catch (fallbackError) {
          console.error("Nie udało się załadować Google Maps:", fallbackError);
          if (!cancelled) callbacks.current.onMapError("Nie udało się załadować Google Maps. Sprawdź klucz, dostęp do API i połączenie.");
        }
      }
    }

    void initialize();
    return () => {
      cancelled = true;
      cleanup();
      if (map) google.maps.event.clearInstanceListeners(map);
      map3d?.remove();
    };
  }, []);

  return <div ref={containerRef} className="h-full w-full" aria-label="Interaktywna mapa Google Maps" />;
});
