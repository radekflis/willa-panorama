# willa-panorama
willa-panorama

## Living Map-OS

Ustaw `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` w `.env.local` oraz w środowisku
wdrożenia i uruchom aplikację ponownie. W projekcie Google Cloud włącz
rozliczenia, Maps JavaScript API oraz Places API (New). Klucz
przeglądarkowy należy ograniczyć do właściwych domen i wymaganych API.
Mapa domyślnie wykorzystuje fotorealistyczny widok 3D Google Maps z natywnymi
kontrolkami oraz pinami miejsc w pobliżu. Kliknięcie miejsca otwiera jego
szczegóły w aplikacji. Kliknięcie pustego miejsca otwiera kartę punktu;
przytrzymanie lub prawy przycisk myszy wybiera przybliżony środek mapy.
Z karty można przeanalizować punkt i wyszukać miejsca w promieniu 2 km.
Karta miejsca umożliwia rozwinięcie szczegółów i wyznaczenie trasy na mapie.
Centralne okno AI można zminimalizować i przywrócić przyciskiem u dołu ekranu.
Zapytanie w oknie AI otwiera warstwę dla wybranego punktu lub środka mapy.
Widok 3D oraz Street View zależą od dostępności danych Google w danej
lokalizacji. Korzystanie z tych usług może generować opłaty.

Lupa korzysta z `/api/geo/verdict` i `/api/geo/layer`; na serwerze wymagany
jest `GEMINI_API_KEY`. Werdykt łączy dostępne dane OSM, Macrostrat i NASA POWER;
rubinowe linki otwierają pełnoekranowe warstwy, które można pogłębiać i
przeglądać przez ścieżkę nawigacji. NASA POWER udostępnia historyczne dzienne
szacunki dla komórki siatki, a dane geologiczne nie potwierdzają złóż.
Niedostępne źródła są pomijane. Endpointy są publiczne i mogą generować koszty
Gemini; przed wdrożeniem należy ograniczyć dostęp lub liczbę wywołań.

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
