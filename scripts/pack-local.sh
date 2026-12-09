#!/bin/sh
# Builds Levande PTZ.app for this Mac without a Developer ID, then signs it ad hoc under its own
# bundle id. Left to electron-builder the ad-hoc signature says "Electron", and macOS then mixes up
# its Camera and Local Network permissions with those of any other Electron app.
set -e
cd "$(dirname "$0")/.."
npm run build
# PACK_VERSION (from scripts/version.sh) becomes the app's version; else package.json's
npx electron-builder --mac dir -c.mac.identity=null -c.mac.notarize=false ${PACK_VERSION:+-c.extraMetadata.version=$PACK_VERSION}
id=$(node -p "require('./package.json').build.appId")
for app in release/mac*/"Levande PTZ.app"; do
	for helper in "$app"/Contents/Frameworks/*.app; do
		codesign --force -s - --entitlements entitlements.mac.plist "$helper"
	done
	codesign --force -s - -i "$id" --entitlements entitlements.mac.plist "$app"
	echo "Built $app"
done
