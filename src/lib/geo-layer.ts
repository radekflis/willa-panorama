import { z } from "zod";

const text = z.string().trim().min(1).max(500);
const coordinates = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});
const color = z.enum(["#ef4444", "#f59e0b", "#10b981", "#06b6d4"]);
const externalUrl = z.string().url().max(2048).refine((value) => {
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
});

export const geoLayerSchema = z.object({
  title: z.string().trim().min(1).max(120).refine((value) => value.split(/\s+/u).length <= 5),
  confidenceScore: z.number().finite().min(0).max(100),
  zones: z.array(z.object({
    id: z.string().trim().min(1).max(120),
    name: text,
    type: z.enum(["mine", "deposit", "probability"]),
    probability: z.number().finite().min(0).max(100),
    color,
    center: coordinates,
    radiusKm: z.number().finite().positive().max(1000),
    summary: text,
    externalUrl: externalUrl.optional(),
    nextLayerTopic: z.string().trim().min(1).max(240).optional(),
  })).min(2).max(4),
  corridors: z.array(z.object({
    name: text,
    color,
    points: z.array(coordinates).min(2).max(100),
  })).min(1).max(2),
  markers: z.array(z.object({
    id: z.string().trim().min(1).max(120),
    name: text,
    category: z.enum(["Kopalnia", "Złoże", "Anomalia Zderzacza"]),
    ...coordinates.shape,
    probability: z.number().finite().min(0).max(100).optional(),
    detail: text,
    externalUrl: externalUrl.optional(),
    externalLabel: z.string().trim().min(1).max(100).optional(),
    nextLayerTopic: z.string().trim().min(1).max(240).optional(),
  })).min(3).max(6),
});

export type GeoLayer = z.infer<typeof geoLayerSchema>;
export type GeoLayerMarker = GeoLayer["markers"][number];
