#!/usr/bin/env bash
# Build Maeve for macOS and the iOS Simulator. Usage: scripts/build-apps.sh [mac|ios|all] [--run]
# ponytail: unsets SDKROOT/LIBRARY_PATH because this Mac's shell exports the macOS SDK, which breaks iOS linking.
set -euo pipefail
cd "$(dirname "$0")/../apps/Maeve"
what="${1:-all}"; run="${2:-}"
DD="${MAEVE_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/Maeve}"
xcodegen generate --quiet
build() { env -u SDKROOT -u LIBRARY_PATH -u LDFLAGS -u CPATH xcodebuild -project Maeve.xcodeproj -configuration Debug -derivedDataPath "$DD" "$@" build 2>&1 | grep -E "error:|warning: .*deprecated|BUILD (SUCCEEDED|FAILED)" || true; }
if [[ "$what" == "mac" || "$what" == "all" ]]; then
  echo "▶ macOS"; build -scheme Maeve-macOS -destination 'platform=macOS' CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO
  [[ "$run" == "--run" ]] && open "$DD/Build/Products/Debug/Maeve.app"
fi
if [[ "$what" == "ios" || "$what" == "all" ]]; then
  echo "▶ iOS Simulator"; build -scheme Maeve-iOS -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO
  if [[ "$run" == "--run" ]]; then
    UDID=$(xcrun simctl list devices booted -j | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next((x["udid"] for v in d["devices"].values() for x in v if x["state"]=="Booted"),""))')
    if [[ -z "$UDID" ]]; then UDID=$(xcrun simctl list devices available -j | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next((x["udid"] for k,v in d["devices"].items() if "iOS" in k for x in v if "iPhone" in x["name"]),""))'); xcrun simctl boot "$UDID"; fi
    open /Applications/Xcode.app/Contents/Applications/DeviceHub.app 2>/dev/null || open -a Simulator || true; xcrun simctl install "$UDID" "$DD/Build/Products/Debug-iphonesimulator/Maeve.app"; xcrun simctl launch "$UDID" com.manushresth.maeve.ios
  fi
fi
