# Katalog systemu SprytoLupa

## Rdzeń UI i silnik mapy

- `src/components/SprytoLupaOverlay.tsx`: kropla, fizyka Squash & Stretch, Tap-to-Glide, synchronizacja z mapą Google oraz wybór kategorii.
- `src/components/sprytoLupaOptics.ts`: obliczenia optyki soczewki.
- MapLibre GL JS: mapa wewnątrz kropli, bazowa ortofotomapa [Esri World Imagery](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer), datowanie nieokreślone.
- `src/lib/sprytolupa/pluginRegistry.ts`: host wtyczek, rejestracja protokołów, montowanie i usuwanie warstw. Wtyczki są domyślnie wyłączone.

## Wtyczki Yang

- `dzialki-xray`: [GUGiK KIEG](https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaEwidencjiGruntow) i [GUGiK KIUT](https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu), WMS; datowanie zależne od usług, nieokreślone w aplikacji.
- `natura-relief`: [AWS Terrarium DEM](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/) i [Macrostrat](https://tiles.macrostrat.org/carto/), kafle; datowanie nieokreślone w aplikacji.
- `energia-negatyw`: [NASA GIBS VIIRS Black Marble](https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/), kafle z 2016-01-01, oraz [GUGiK KIUT](https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaUzbrojeniaTerenu), WMS, datowanie nieokreślone.
- `mauritania-minerals`: domyślnie wyłączona, zarejestrowana w hoście bez zmiany istniejących kategorii UI. Źródła katalogowe USGS:
  - [PRISM-II Phase V Mauritania](https://pubs.usgs.gov/publication/ofr20131280), 2015, złoża mineralne.
  - [Geologic Map of Mauritania Phase V](https://www.usgs.gov/publications/geologic-map-mauritania-phase-v-deliverables-51a-51b-and-51c), 2015, geologia, docelowo PMTiles.
  - [Geospatial Data for Africa](https://www.usgs.gov/data/compilation-geospatial-data-gis-mineral-industries-and-related-infrastructure-africa), różne lata, kopalnie i infrastruktura, docelowo GeoJSON.
  - [MRDS](https://mrdata.usgs.gov/mrds), do 2011; systematyczne aktualizacje zakończone w 2011 r.

Adresy USGS prowadzą do opisów danych, nie są gotowymi adresami kafli. PMTiles wymaga `NEXT_PUBLIC_MAURITANIA_PMTILES_URL` i nazwy warstwy wektorowej `NEXT_PUBLIC_MAURITANIA_PMTILES_SOURCE_LAYER`. GeoJSON jest pobierany z `NEXT_PUBLIC_MAURITANIA_GEOJSON_URL` lub opcjonalnego `/data/mauritania-sample.geojson`. Brak pliku GeoJSON jest pomijany. Dane należy przygotować i udostępnić osobno.

## Backend PostGIS i API

- `supabase/migrations/20261204_sprytolupa_postgis.sql`: tabele warstw i obiektów, indeksy GiST geometrii i geografii oraz RPC `analyze_lens_intersection`. Wynik zawiera liczbę obiektów, datowanie, zastrzeżenia i ważony indeks bazowy. Opcjonalny argument `p_active_layers` filtruje identyfikatory warstw; pusta lista nie zwraca żadnych trafień.
- `POST /api/sprytolupa/xray`: przyjmuje `lng`, `lat`, opcjonalne `radiusM` i `activeLayers`; przy braku konfiguracji lub niedostępności RPC zwraca katalog. Tryb live wymaga wdrożenia migracji, wczytania danych oraz ustawienia `NEXT_PUBLIC_SUPABASE_URL` i `SUPABASE_SERVICE_ROLE_KEY`.
- `scripts/import-geojson-postgis.mjs`: importuje obiekty GeoJSON partiami do `sprytolupa_features`. Uruchomienie: `node scripts/import-geojson-postgis.mjs <plik.geojson> <layer_slug>`; zmienne `NEXT_PUBLIC_SUPABASE_URL` i `SUPABASE_SERVICE_ROLE_KEY` muszą być dostępne w środowisku, a warstwa o podanym slug musi istnieć w `sprytolupa_layers`.
- Licznik `ΣA` w kropli wyświetla `baseCrossIndex` z PostGIS po 600 ms bez zmiany położenia lub zoomu. Nowy ruch anuluje poprzednie zapytanie; trafienie pokazuje źródło, datowanie i delikatną poświatę. Bez wyniku PostGIS licznik wynosi `0.00`.
- Endpoint używa klucza serwisowego i nie weryfikuje tożsamości: przed publicznym wdrożeniem należy ograniczyć dostęp i zabezpieczyć tabele oraz RPC odpowiednimi uprawnieniami.