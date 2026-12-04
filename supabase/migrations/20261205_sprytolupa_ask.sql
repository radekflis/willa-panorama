CREATE OR REPLACE FUNCTION search_sprytolupa_features(
  p_country text DEFAULT NULL,
  p_commodities text[] DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS TABLE (
  name text,
  commodity text,
  country text,
  layer_slug text,
  lng double precision,
  lat double precision
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    f.properties->>'name',
    f.properties->>'commodity',
    f.properties->>'country',
    f.layer_slug,
    ST_X(ST_Centroid(f.geom)),
    ST_Y(ST_Centroid(f.geom))
  FROM sprytolupa_features f
  JOIN sprytolupa_layers l ON l.slug = f.layer_slug
  WHERE NOT ST_IsEmpty(f.geom)
    AND (p_country IS NULL OR lower(f.properties->>'country') = lower(p_country))
    AND (p_commodities IS NULL OR EXISTS (
      SELECT 1
      FROM unnest(regexp_split_to_array(lower(COALESCE(f.properties->>'commodity', '')), '[^a-z]+')) AS word(value)
      WHERE word.value = ANY(p_commodities)
    ))
    AND (p_name IS NULL OR strpos(lower(COALESCE(f.properties->>'name', '')), lower(p_name)) > 0
      OR strpos(lower(COALESCE(f.properties->>'commodity', '')), lower(p_name)) > 0)
  ORDER BY f.properties->>'name' NULLS LAST, f.id
  LIMIT 10;
$$;

REVOKE ALL ON FUNCTION search_sprytolupa_features(text, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_sprytolupa_features(text, text[], text) TO service_role;