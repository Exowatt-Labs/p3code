#!/bin/bash
# Install (or refresh) "/Applications/P3 Code Dev.app": a tiny launcher bundle
# that runs the desktop dev build LIVE off the live worktree (Vite HMR + bundle
# watchers) on a fresh copy of the production data. See exowatt/README.md ("Live dev loop").
#
#   exowatt/dev-launcher/install.sh [--repo DIR] [--branch NAME]
#
# --repo defaults to ~/Developer/p3code-live. If it does not exist it is cloned
# from Exowatt-Labs/p3code onto a local branch `live` tracking origin/<--branch>
# (default exowatt/main). An existing directory is used as is — it may just as
# well be a `git worktree` of another clone; the launcher follows whatever
# upstream the checked-out branch tracks.
set -euo pipefail

REPO_DIR="$HOME/Developer/p3code-live"
BRANCH="exowatt/main"
LOCAL_BRANCH="live"
REMOTE_URL="https://github.com/Exowatt-Labs/p3code.git"
APP_PATH="/Applications/P3 Code Dev.app"
BUNDLE_ID="com.exowatt.p3code.dev"

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO_DIR="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd "$HERE/../.." && pwd)"
ICON_SRC="$SOURCE_ROOT/assets/dev/blueprint-macos-1024.png"
[ -f "$ICON_SRC" ] || { echo "missing $ICON_SRC" >&2; exit 1; }

# `.git` is a file in a linked worktree, so ask git rather than testing for a directory.
if ! git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Cloning $REMOTE_URL ($BRANCH) into $REPO_DIR as local branch $LOCAL_BRANCH"
  git clone --branch "$BRANCH" "$REMOTE_URL" "$REPO_DIR"
  git -C "$REPO_DIR" checkout -q -b "$LOCAL_BRANCH" --track "origin/$BRANCH"
fi

echo "Building $APP_PATH"
rm -rf "$APP_PATH"
mkdir -p "$APP_PATH/Contents/MacOS" "$APP_PATH/Contents/Resources"

install -m 0755 "$HERE/p3-code-dev.sh" "$APP_PATH/Contents/MacOS/p3-code-dev"
cat >"$APP_PATH/Contents/Resources/p3-code-dev.env" <<EOF
P3_DEV_REPO="$REPO_DIR"
P3_DEV_BRANCH="$BRANCH"
EOF

# .icns from the 1024 blueprint PNG (same recipe as apps/desktop/scripts/electron-launcher.mjs).
ICONSET="$(mktemp -d)/icon.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$ICON_SRC" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$ICON_SRC" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP_PATH/Contents/Resources/icon.icns"
rm -rf "$(dirname "$ICONSET")"

cat >"$APP_PATH/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>P3 Code Dev</string>
  <key>CFBundleExecutable</key><string>p3-code-dev</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>P3 Code Dev</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF

codesign --force --sign - "$APP_PATH" >/dev/null 2>&1 || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_PATH" >/dev/null 2>&1 || true
touch "$APP_PATH"

echo "Installed $APP_PATH -> live worktree $REPO_DIR"
echo "Open it from Spotlight ('P3 Code Dev'); logs: ~/Library/Logs/P3 Code Dev/"
