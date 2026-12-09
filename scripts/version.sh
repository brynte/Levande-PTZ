#!/bin/sh
# Skriver nästa releases version: yy.m.N, "26.12.1" = första releasen i december 2026
# (svensk tid). Samma schema som alla Levande Videos projekt.
# Releaser är taggar "v26.12.1": en commit som redan har en behåller den, annars blir N ett
# mer än månadens högsta. scripts/publish-mac.sh sätter taggen när bygget är publicerat.
set -eu
cd "$(dirname "$0")/.."
git fetch -q --tags origin 2>/dev/null || true
OWN="$(git tag --points-at HEAD -l "v[0-9]*.[0-9]*.[0-9]*" | sed "s/^v//" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
if [ -n "$OWN" ]; then
  echo "$OWN"
  exit 0
fi
MONTH="$(TZ=Europe/Stockholm date +%y.%-m)"
LAST="$(git tag -l "v$MONTH.*" | sed "s/^v$MONTH\.//" | grep -E '^[0-9]+$' | sort -n | tail -1 || true)"
echo "$MONTH.$(( ${LAST:-0} + 1 ))"
