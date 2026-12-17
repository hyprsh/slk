#!/bin/sh
# Builds the iOS app (docs/architecture.md). Needs Xcode 27.1 or later (the Duo resizes only apps built with the iOS 27.1 SDK)
# and XcodeGen.
#   ./build.sh             for the simulator (optional SLK_HOST, defaults to http://127.0.0.1:7718/)
#   ./build.sh testflight  signs with the App Store Connect key and uploads to TestFlight: SLK_HOST, ASC_KEY_ID,
#                          ASC_ISSUER_ID and SLK_TEAM; key at ~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8
set -eu
cd "$(dirname "$0")"
# The app icon: the Home Screen icon of `bun run build`, 512 px drawn at 1024 (the build keeps no SVG of it).
test -f ../dist/web/icon-512.png || (cd .. && ./node_modules/.bin/bun run build >/dev/null)
icons=Sources/Assets.xcassets/AppIcon.appiconset
sips -s format png -z 1024 1024 ../dist/web/icon-512.png --out "$icons/icon-1024.png" >/dev/null
test -f "$icons/icon-1024.png"
xcodegen generate --quiet
if [ "${1:-}" = testflight ]; then
  : "${SLK_HOST:?set SLK_HOST to your host URL (for example https://your-mac.ts.net/)}"
  case "$SLK_HOST" in
    https://*) ;;
    *) echo "SLK_HOST must be an https:// URL" >&2; exit 1 ;;
  esac
  key="$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8"
  test -f "$key" || { echo "missing App Store Connect key at $key" >&2; exit 1; }
  # Each upload needs a build number of its own.
  build=$(date -u +%Y%m%d%H%M)
  rm -rf build/slk.xcarchive build/export
  xcodebuild -project slk.xcodeproj -scheme slk -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath build -archivePath build/slk.xcarchive DEVELOPMENT_TEAM="$SLK_TEAM" \
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="Apple Distribution" PROVISIONING_PROFILE_SPECIFIER='$(SLK_PROFILE)' \
    CURRENT_PROJECT_VERSION="$build" SLK_HOST="$SLK_HOST" archive
  cat >build/export.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>teamID</key><string>$SLK_TEAM</string>
  <!-- An App Manager key may not use Apple's cloud signing: the distribution certificate is in the login keychain and
       the profiles "slk App Store" and "slk Widgets App Store" in Xcode's folder, made with the key (#59). -->
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key><dict>
    <key>sh.hypr.slk.ios</key><string>slk App Store</string>
    <key>sh.hypr.slk.ios.widgets</key><string>slk Widgets App Store</string>
  </dict>
  <key>testFlightInternalTestingOnly</key><true/>
</dict></plist>
EOF
  xcodebuild -exportArchive -archivePath build/slk.xcarchive -exportOptionsPlist build/export.plist \
    -exportPath build/export
  xcrun altool --upload-app -f build/export/slk.ipa -t ios --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
  echo "uploaded build $build"
else
  xcodebuild -project slk.xcodeproj -scheme slk -configuration Debug -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath build SLK_HOST="${SLK_HOST:-http://127.0.0.1:7718/}" build
fi
