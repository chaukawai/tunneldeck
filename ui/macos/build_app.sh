#!/bin/bash
set -euo pipefail

UI_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$UI_DIR/../.." && pwd)"
BUILD_DIR="$PROJECT_ROOT/.build/macos"
APP="$PROJECT_ROOT/dist/TunnelDeck.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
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
  iconutil -c icns "$ICONSET" -o "$ICON_ICNS"
fi
if [ -f "$ICON_ICNS" ]; then
  cp "$ICON_ICNS" "$RESOURCES/AppIcon.icns"
fi
printf '%s\n' "$PROJECT_ROOT" > "$RESOURCES/project-root.txt"
chmod +x "$MACOS/TunnelDeck"
codesign --force --deep --sign - "$APP"

echo "✅ Built: $APP"
echo "Open with: open \"$APP\""
