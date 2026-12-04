CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS sprytolupa_layers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  category text NOT NULL,
  source_name text NOT NULL,
  data_vintage text,
  caveat text,
  weight_default double precision DEFAULT 1.0,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sprytolupa_features (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  layer_slug text NOT NULL REFERENCES sprytolupa_layers(slug) ON DELETE CASCADE,
  properties jsonb DEFAULT '{}'::jsonb,
  geom geometry(Geometry, 4326) NOT NULL,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sprytolupa_features_geom
  ON sprytolupa_features USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_sprytolupa_features_geography
  ON sprytolupa_features USING GIST ((geom::geography));

CREATE OR REPLACE FUNCTION analyze_lens_intersection(
  p_lng double precision,
  p_lat double precision,
  p_radius_m double precision,
  p_active_layers text[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  WITH hits AS (
    SELECT
      f.layer_slug,
      l.source_name,
      l.data_vintage,
      l.caveat,
      l.weight_default,
      count(*) AS feature_count
    FROM sprytolupa_features f
    JOIN sprytolupa_layers l ON l.slug = f.layer_slug
    WHERE (p_active_layers IS NULL OR f.layer_slug = ANY(p_active_layers))
    AND ST_DWithin(
      f.geom::geography,
      ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography,
      p_radius_m
    )
    GROUP BY f.layer_slug, l.source_name, l.data_vintage, l.caveat, l.weight_default
  )
  SELECT jsonb_build_object(
    'center', jsonb_build_object('lng', p_lng, 'lat', p_lat, 'radiusM', p_radius_m),
    'totalLayersHit', (SELECT count(*) FROM hits),
    'baseCrossIndex', COALESCE((SELECT sum(feature_count * weight_default) FROM hits), 0),
    'layers', COALESCE((SELECT jsonb_agg(hits) FROM hits), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION analyze_lens_intersection(
  p_lng double precision,
  p_lat double precision,
  p_radius_m double precision DEFAULT 1500
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT analyze_lens_intersection(p_lng, p_lat, p_radius_m, NULL::text[]);
$$;