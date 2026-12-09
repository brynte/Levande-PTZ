#!/bin/bash
# Bygger Levande PTZ.app som DMG och lägger den på Planens server som
# https://planen.levandevideo.se/download/Levande-PTZ.dmg, med versionen i levande-ptz-mac.txt
# och vad som ändrats sedan förra releasen i levande-ptz-notes.txt bredvid (appen läser båda
# för "Ny version"), och taggar commiten v<version>.
#   scripts/publish-mac.sh             (committa först: versionen taggas på commiten)
#   scripts/publish-mac.sh --no-upload bygger bara release/Levande-PTZ-<version>.dmg
# Uppladdat under annat namn och sedan bytt, så att ingen laddar ner en halv fil.
set -euo pipefail
cd "$(dirname "$0")/.."
PI="${PI:-pi.levandevideo.se}"
UPLOAD=1
[ "${1:-}" = "--no-upload" ] && UPLOAD=0
git diff --quiet HEAD || { echo "ocommittade ändringar: committa först, versionen taggas på commiten" >&2; exit 1; }
VERSION="$(scripts/version.sh)"
PACK_VERSION="$VERSION" sh scripts/pack-local.sh >/dev/null
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -R "release/mac-arm64/Levande PTZ.app" "$STAGE/"
ln -s /Applications "$STAGE/Program"
DMG="release/Levande-PTZ-$VERSION.dmg"
hdiutil create -quiet -volname "Levande PTZ" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
# Ändringarna sedan förra releasens tagg, en rad per commit
PREV="$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --merged HEAD | grep -vx "v$VERSION" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 || true)"
NOTES="$STAGE/notes.txt"
git log --no-merges --format=%s ${PREV:+"$PREV"..}HEAD | head -40 > "$NOTES"
ls -la "$DMG"
[ "$UPLOAD" = 1 ] || exit 0
D=planen/dist/download
scp -q "$DMG" "$PI:$D/Levande-PTZ.dmg.part"
scp -q "$NOTES" "$PI:$D/levande-ptz-notes.txt"
ssh "$PI" "cd ~/$D && mv Levande-PTZ.dmg.part Levande-PTZ.dmg && echo $VERSION > levande-ptz-mac.txt"
curl -sI https://planen.levandevideo.se/download/Levande-PTZ.dmg | grep -iE "^HTTP|content-length"
git tag --points-at HEAD | grep -qx "v$VERSION" || git tag "v$VERSION"
git push -q origin "v$VERSION"
echo "publicerade och taggade v$VERSION"
