import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@google/earthengine"],
  outputFileTracingIncludes: {
    "/api/sprytolupa/map-worker": ["./node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs"],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co" },
    ],
  },
  experimental: {
    serverActions: {
      allowedOrigins: ["localhost:3000", "localhost:3001", "*.app.github.dev"],
    },
  },
};

export default nextConfig;