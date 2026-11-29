import { z } from "zod";

const text = z.string().trim().min(1).max(2000);

export const geoLayerSchema = z.object({
  title: text,
  category: text,
  confidenceScore: z.number().finite().min(0).max(100),
  confidenceLabel: text,
  executiveVerdict: text,
  metrics: z.array(z.object({
    label: text,
    value: text,
    accent: z.enum(["emerald", "amber", "rose", "cyan"]),
  })).max(30),
  hotspots: z.array(z.object({
    name: text,
    detail: text,
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  })).max(30),
  deepDiveLinks: z.array(z.object({ label: text, topic: text })).max(20),
  externalSources: z.array(z.object({
    label: text,
    url: z.string().url().max(2048).refine((value) => {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
    }),
  })).max(20),
});

export type GeoLayer = z.infer<typeof geoLayerSchema>;
