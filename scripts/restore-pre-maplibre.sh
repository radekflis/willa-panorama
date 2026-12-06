#!/usr/bin/env bash
set -e
echo "=== PRZYWRACANIE PROJEKTU DO PUNKTU: checkpoint-pre-maplibre-v4.5 ==="
git fetch --all --tags
git checkout -B main checkpoint-pre-maplibre-v4.5
echo "Gotowe! Jesteś z powrotem na bezpiecznym punkcie przed MapLibre 3D."
echo "Jeśli chcesz też cofnąć produkcję na GitHub/Vercel, wpisz: git push --force-with-lease origin main"
