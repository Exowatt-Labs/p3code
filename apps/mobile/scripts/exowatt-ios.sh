#!/usr/bin/env bash
# P3 Code for iPhone (APP_VARIANT=exowatt): archive, sign and upload to TestFlight on a Mac with
# Xcode. No EAS: Expo prebuild writes the native project and Xcode signs it with the Exowatt
# App Store Connect API key (automatic signing, cloud-managed distribution certificate).
#
#   apps/mobile/scripts/exowatt-ios.sh archive   prebuild + signed IPA in ~/Developer/p3code-ios-builds
#   apps/mobile/scripts/exowatt-ios.sh upload    upload the newest IPA to App Store Connect
#   apps/mobile/scripts/exowatt-ios.sh ship      archive + upload
#   apps/mobile/scripts/exowatt-ios.sh mini [cmd]  from the devbox: copy HEAD to the Mac mini, run cmd there (default ship)
#
# Needs ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8 and ASC_ISSUER (or
# ~/.appstoreconnect/exowatt-asc-issuer). The key lives on mbx2 in ~/.config/exowatt-apple-signing.
set -euo pipefail

TEAM_ID="62D5L6T44Y"
ASC_KEY_ID="${ASC_KEY_ID:-WZ8F8BT6U7}"
# The devbox reaches the mini through a jump host, so remote commands are quoted twice.
MINI_SSH="${MINI_SSH:-ssh 100.66.73.14 ssh mac-mini}"
MINI_DIR="${MINI_DIR:-Developer/p3code-ios}"

cd "$(dirname "$0")/../../.."   # repo root

if [ "${1:-}" = "mini" ]; then
  echo "→ copy $(git rev-parse --short HEAD) to the mini:$MINI_DIR"
  # .repos is vendored reference source, not part of the pnpm workspace.
  git archive HEAD -- . ':!.repos' | gzip -1 | $MINI_SSH \
    "'mkdir -p ~/$MINI_DIR && cd ~/$MINI_DIR && find . -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} + && tar -xzf -'"
  exec $MINI_SSH "'cd ~/$MINI_DIR && bash apps/mobile/scripts/exowatt-ios.sh ${2:-ship}'"
fi

export PATH="/opt/homebrew/bin:$PATH"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8   # CocoaPods needs a UTF-8 locale
export APP_VARIANT=exowatt CI=1 EXPO_NO_GIT_STATUS=1
ASC_KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
ASC_ISSUER="${ASC_ISSUER:-$(cat "$HOME/.appstoreconnect/exowatt-asc-issuer" 2>/dev/null || true)}"
OUT="$HOME/Developer/p3code-ios-builds"
PNPM="npx -y pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1]')"
mkdir -p "$OUT"
[ -f "$ASC_KEY_PATH" ] && [ -n "$ASC_ISSUER" ] || { echo "missing $ASC_KEY_PATH or ASC_ISSUER" >&2; exit 1; }

log() { printf '\n→ %s\n' "$*"; }

# Xcode's API-key development certificate lives in this keychain. Over ssh it is locked (codesign
# fails with errSecInternalComponent) and outside the search list ("private key is not installed").
SIGNING_KEYCHAIN="${SIGNING_KEYCHAIN:-$HOME/Library/Keychains/scrawl-mini-ship.keychain-db}"
SIGNING_KEYCHAIN_PW="${SIGNING_KEYCHAIN_PW:-$HOME/.appstoreconnect/scrawl-mini-ship-keychain.pw}"
unlock_signing_keychain() {
  [[ -f "$SIGNING_KEYCHAIN" && -f "$SIGNING_KEYCHAIN_PW" ]] || return 0
  local pw; pw="$(cat "$SIGNING_KEYCHAIN_PW")"
  security list-keychains -d user | grep -q "$SIGNING_KEYCHAIN" ||
    security list-keychains -d user -s $(security list-keychains -d user | tr -d '"') "$SIGNING_KEYCHAIN"
  security unlock-keychain -p "$pw" "$SIGNING_KEYCHAIN"
  security set-keychain-settings "$SIGNING_KEYCHAIN"   # no auto-lock mid-archive
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pw" "$SIGNING_KEYCHAIN" >/dev/null 2>&1 || true
}

xcb() {
  local logfile="$1"; shift
  xcodebuild "$@" >"$logfile" 2>&1 || { grep -E 'error:|BUILD FAILED|EXPORT FAILED' "$logfile" | head -30; tail -40 "$logfile"; return 1; }
  tail -3 "$logfile"
}

cmd_archive() {
  # Build numbers only need to grow; a UTC timestamp does that without asking App Store Connect.
  local build="${IOS_BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}"
  # Whole workspace: Metro bundles packages/* sources whose deps mobile does not declare.
  log "pnpm install"
  $PNPM install --frozen-lockfile
  log "expo prebuild (build $build)"
  (cd apps/mobile && npx expo prebuild --platform ios --clean --no-install && cd ios && pod install --silent)
  # Every target (app, widgets, share extension) must carry the same build number: plists that
  # spell it out get it here, generated ones get CURRENT_PROJECT_VERSION below.
  find apps/mobile/ios -name Info.plist -not -path '*/Pods/*' -not -path '*/build/*' -print0 |
    xargs -0 -I{} /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $build" {} 2>/dev/null || true
  unlock_signing_keychain
  local ws scheme archive="$OUT/p3code-$build.xcarchive" export_dir="$OUT/export-$build"
  ws="$(ls -d apps/mobile/ios/*.xcworkspace | head -1)"; scheme="$(basename "$ws" .xcworkspace)"
  local auth=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER")
  log "xcodebuild archive (build $build, log $OUT/archive-$build.log)"
  xcb "$OUT/archive-$build.log" -workspace "$ws" -scheme "$scheme" -configuration Release \
    -destination 'generic/platform=iOS' -archivePath "$archive" \
    DEVELOPMENT_TEAM="$TEAM_ID" CODE_SIGN_STYLE=Automatic CURRENT_PROJECT_VERSION="$build" "${auth[@]}" archive
  cat >"$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>destination</key><string>export</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  log "export IPA"
  xcb "$OUT/export-$build.log" -exportArchive -archivePath "$archive" -exportPath "$export_dir" \
    -exportOptionsPlist "$OUT/ExportOptions.plist" "${auth[@]}"
  cp "$(ls "$export_dir"/*.ipa | head -1)" "$OUT/p3code-$build.ipa"
  echo "IPA=$OUT/p3code-$build.ipa"
}

cmd_upload() {
  local ipa="${1:-$(ls -t "$OUT"/p3code-*.ipa | head -1)}"
  log "upload $(basename "$ipa") to App Store Connect"
  xcrun altool --upload-app --type ios --file "$ipa" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER"
}

case "${1:-}" in
  archive) cmd_archive ;;
  upload) shift; cmd_upload "$@" ;;
  ship) cmd_archive; cmd_upload ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
