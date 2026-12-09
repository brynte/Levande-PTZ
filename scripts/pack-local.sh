#!/bin/sh
# Builds PTZ Pilot.app for this Mac without a Developer ID, then signs it ad hoc under its own
# bundle id. Left to electron-builder the ad-hoc signature says "Electron", and macOS then mixes up
# its Camera and Local Network permissions with those of any other Electron app.
set -e
cd "$(dirname "$0")/.."
npm run build
npx electron-builder --mac dir -c.mac.identity=null -c.mac.notarize=false
id=$(node -p "require('./package.json').build.appId")
for app in release/mac*/"PTZ Pilot.app"; do
	for helper in "$app"/Contents/Frameworks/*.app; do
		codesign --force -s - --entitlements entitlements.mac.plist "$helper"
	done
	codesign --force -s - -i "$id" --entitlements entitlements.mac.plist "$app"
	echo "Built $app"
done
