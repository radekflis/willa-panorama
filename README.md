# willa-panorama
willa-panorama

## Living Map-OS

Ustaw `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` w `.env.local` oraz w środowisku
wdrożenia i uruchom aplikację ponownie. W projekcie Google Cloud włącz
rozliczenia i Maps JavaScript API. Klucz
przeglądarkowy należy ograniczyć do właściwych domen i wymaganych API.
Panel wykorzystuje mapę satelitarną oraz nakładki XYZ. Przyciski Lupy
generują warstwę dla aktualnego środka mapy, a AlphaEarth porównuje piksele
z embeddingiem z tego punktu z 2024 r. Suwak steruje widocznością nakładki.
Pole Go korzysta z `/api/geo/intent` i wymaga serwerowego `GEMINI_API_KEY`:
przenosi mapę nad rozpoznany cel, po czym wybiera pasującą warstwę.

Wnętrze SprytoLupy wykorzystuje MapLibre GL JS i satelitarny podkład Esri
World Imagery bez klucza API; warstwy zewnętrznej mapy Google nie są
automatycznie kopiowane do soczewki. Wtyczki zgodne z interfejsem
`LensPlugin` w `src/lib/sprytolupa/pluginRegistry.ts` można dodać do listy
`pluginsByIntent` w komponencie. Przyciski paska wybierają wyłącznie warstwy
wewnątrz kropli: Działki (GUGiK KIEG i KIUT), Energia (NASA Black Marble
z 2016 r. i KIUT od zoomu 13), Natura (AWS Terrarium i Macrostrat);
Wszystkie przywraca czysty podkład. Dostępność i pokrycie danych zależą od
usług zewnętrznych. Host udostępnia `setEnabled` i `destroy`;
asynchroniczne `mount` powinno zakończyć się także po odmontowaniu komponentu,
aby host mógł zwolnić zasoby wtyczki.

Geologia Macrostrat działa bez konta Earth Engine. Dla pozostałych warstw
ustaw na serwerze `GEE_SERVICE_ACCOUNT_JSON` (pełny JSON klucza konta
serwisowego) i `GEE_PROJECT_ID`. Projekt Google Cloud musi mieć włączone
Earth Engine API, być zarejestrowany w Earth Engine, a konto serwisowe musi
mieć dostęp do projektu i zbiorów danych. Klucza nie należy umieszczać w
repozytorium ani ujawniać w przeglądarce. Bez JSON-a wyświetlany jest
Macrostrat z komunikatem o konfiguracji. Błędy konfiguracji i brak danych
w punkcie są zgłaszane w interfejsie.

Sentinel-2 i Landsat-9 wykorzystują medianę scen z ostatniego roku o
zachmurzeniu sceny poniżej 15%; chmury i inne artefakty mogą pozostać.
Kompozycja Sentinel-2 jest wskaźnikowa, nie potwierdza minerałów ani złóż.
Landsat przedstawia temperaturę powierzchni w °C, a nie bezpośrednio
temperaturę podłoża. Pokrycie i rozdzielczość zależą od zbioru danych.
Publiczne endpointy `/api/geo/raster` i `/api/geo/intent` mogą generować
koszty Google Cloud i Gemini; przed wdrożeniem ogranicz dostęp lub liczbę
wywołań oraz ustaw limity kosztów.

Karta punktu korzysta z backendu `/api/geo/intelligence`.
Na serwerze ustaw
`GOOGLE_MAPS_SERVER_KEY` (w razie braku używany jest klucz przeglądarkowy)
i włącz Elevation API, Solar API, Air Quality API, Pollen API oraz Weather API.
Ogranicz klucze do wymaganych usług i źródeł. Dostępność danych zależy od
lokalizacji, a zapytania mogą generować opłaty. Wyniki są przechowywane przez
10 minut w pamięci danego procesu serwera; błędy usług nie są buforowane.
Endpoint analizy jest publiczny, dlatego przed publicznym wdrożeniem należy
ograniczyć dostęp lub liczbę wywołań oraz ustawić limity kosztów Google Cloud.

Czas, dystans i linia trasy korzystają z Routes API, które należy włączyć dla
klucza serwerowego. Trasa jest wyznaczana dla wybranego trybu podróży; punkt
początkowy można wpisać lub użyć lokalizacji przeglądarki. Jeśli lokalizacja
jest niedostępna, używany jest aktualny środek mapy. Przytrzymanie wybiera
przybliżony środek, nie współrzędne palca. Publiczne endpointy
`/api/geo/insights` i `/api/geo/route` wymagają przed wdrożeniem ograniczenia
dostępu lub liczby wywołań oraz limitów kosztów Google Cloud. Dostępność tras
i danych zależy od lokalizacji i konfiguracji usług.

## Prototyp spaceru 3D

Przycisk „Spacer 3D” otwiera punkt aktualnie znajdujący się pod SprytoLupą.
Mapa wykorzystuje obraz Esri World Imagery oraz wysokości AWS Terrarium;
opcjonalnie pokazuje istniejące nakładki GUGiK lub Macrostrat. Dostępność,
aktualność i licencje danych zależą od dostawców. Widoczne w mapie 3D
prostopadłościenne przybliżenie i wnętrze to wyłącznie model pokazowy 10 × 8 m,
nie projekt budynku ani granica działki. Kolor materiału można zmieniać.
W widoku wnętrza strzałki przesuwają kamerę, a przeciąganie obraca widok.
Data i godzina są podawane w UTC; przybliżona pozycja słońca steruje
oświetleniem wnętrza, ale nie cieniami mapy. Nie są to obliczenia projektowe.
Prototyp nie importuje jeszcze rzutów, IFC ani modeli 3D użytkownika; nie
wykorzystuje też automatycznie katalogu źródeł Supabase.
