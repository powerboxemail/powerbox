#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/target/macos}"
APP_DIR="$OUT_DIR/Powerbox.app"
VERSION="${POWERBOX_VERSION:-0.1.0}"

echo "Building powerbox-desktop (release)..."
cargo build --release -p powerbox-desktop --manifest-path "$ROOT_DIR/Cargo.toml"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "$ROOT_DIR/target/release/powerbox-desktop" "$APP_DIR/Contents/MacOS/powerbox-desktop"
chmod +x "$APP_DIR/Contents/MacOS/powerbox-desktop"

cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Powerbox</string>
  <key>CFBundleExecutable</key>
  <string>powerbox-desktop</string>
  <key>CFBundleIdentifier</key>
  <string>email.powerbox.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Powerbox</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
</dict>
</plist>
PLIST

if [[ -n "${MACOS_SIGN_IDENTITY:-}" ]]; then
  echo "Signing $APP_DIR with $MACOS_SIGN_IDENTITY..."
  codesign --force --deep --options runtime --sign "$MACOS_SIGN_IDENTITY" "$APP_DIR"
fi

SIZE="$(du -sh "$APP_DIR" | awk '{print $1}')"
echo "Bundled $APP_DIR ($SIZE)"
