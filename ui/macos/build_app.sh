#!/bin/bash
set -euo pipefail

UI_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$UI_DIR/../.." && pwd)"
BUILD_DIR="$PROJECT_ROOT/.build/macos"
APP="$PROJECT_ROOT/dist/TunnelDeck.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
BUNDLED_ROOT="$RESOURCES/tunneldeck"
MODULE_CACHE="$BUILD_DIR/ModuleCache"
ARM_BINARY="$BUILD_DIR/TunnelDeck-arm64"
INTEL_BINARY="$BUILD_DIR/TunnelDeck-x86_64"

mkdir -p "$MACOS" "$RESOURCES" "$MODULE_CACHE"

swiftc \
  -parse-as-library \
  -O \
  -module-cache-path "$MODULE_CACHE" \
  -target "arm64-apple-macos13.0" \
  "$UI_DIR/Sources/TunnelDeckApp.swift" \
  -o "$ARM_BINARY"

swiftc \
  -parse-as-library \
  -O \
  -module-cache-path "$MODULE_CACHE" \
  -target "x86_64-apple-macos13.0" \
  "$UI_DIR/Sources/TunnelDeckApp.swift" \
  -o "$INTEL_BINARY"

lipo -create "$ARM_BINARY" "$INTEL_BINARY" -output "$MACOS/TunnelDeck"
cp "$UI_DIR/Resources/Info.plist" "$CONTENTS/Info.plist"
ICONSET="$UI_DIR/Resources/AppIcon.iconset"
ICON_ICNS="$UI_DIR/Resources/AppIcon.icns"
if [ -d "$ICONSET" ]; then
  if ! iconutil -c icns "$ICONSET" -o "$ICON_ICNS"; then
    echo "⚠️  AppIcon.iconset is invalid; using the existing AppIcon.icns"
  fi
fi
if [ -f "$ICON_ICNS" ]; then
  cp "$ICON_ICNS" "$RESOURCES/AppIcon.icns"
fi

# Ship the control scripts with the app. This avoids baking the build machine's
# absolute repository path into the bundle, so a copied app works on another Mac.
mkdir -p "$BUNDLED_ROOT"
cp "$PROJECT_ROOT/tunnelctl" "$BUNDLED_ROOT/tunnelctl"
cp -R "$PROJECT_ROOT/core" "$BUNDLED_ROOT/core"
cp -R "$PROJECT_ROOT/apps" "$BUNDLED_ROOT/apps"
chmod +x "$BUNDLED_ROOT/tunnelctl" "$BUNDLED_ROOT"/core/*.sh "$BUNDLED_ROOT"/apps/*/*.sh
# Older builds stored the absolute source checkout in this file. It is no longer
# used and must not be included in a distributable app.
rm -f "$RESOURCES/project-root.txt"
chmod +x "$MACOS/TunnelDeck"
codesign --force --deep --sign - "$APP"

echo "✅ Built: $APP"
echo "Open with: open \"$APP\""
