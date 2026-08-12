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

# Replacing an app bundle while that same app is running can leave the bundle
# half-written on macOS. Refuse early with an actionable recovery step.
if pgrep -f "$APP/Contents/MacOS/TunnelDeck" >/dev/null 2>&1; then
  echo "❌ TunnelDeck.app is currently open." >&2
  echo "Quit TunnelDeck, then run the build again." >&2
  exit 1
fi

# The app bundle is generated output. Recreate it cleanly so a previous build
# cannot leave nested scripts, AppleDouble files, or obsolete resources behind.
rm -rf "$APP"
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
ditto --norsrc --noextattr "$PROJECT_ROOT/tunnelctl" "$BUNDLED_ROOT/tunnelctl"
ditto --norsrc --noextattr "$PROJECT_ROOT/core" "$BUNDLED_ROOT/core"
ditto --norsrc --noextattr "$PROJECT_ROOT/apps" "$BUNDLED_ROOT/apps"
chmod +x "$BUNDLED_ROOT/tunnelctl" "$BUNDLED_ROOT"/core/*.sh "$BUNDLED_ROOT"/apps/*/*.sh

# Bundle both supported CPU variants. Recipients can run the app immediately,
# without installing Swift, Xcode, Homebrew, Go, or Wireproxy themselves.
mkdir -p "$BUNDLED_ROOT/bin"
WIREPROXY_ARCH=arm64 \
  WIREPROXY_DESTINATION="$BUNDLED_ROOT/bin/wireproxy-arm64" \
  "$PROJECT_ROOT/core/install_wireproxy_no_go.sh"
WIREPROXY_ARCH=x86_64 \
  WIREPROXY_DESTINATION="$BUNDLED_ROOT/bin/wireproxy-x86_64" \
  "$PROJECT_ROOT/core/install_wireproxy_no_go.sh"

# Finder metadata and provenance attributes are not app resources. Strip them
# from generated output so pkgbuild does not turn them into ._* payload files.
rm -f "$BUNDLED_ROOT/apps/.DS_Store"
xattr -cr "$APP" || true

# Older builds stored the absolute source checkout in this file. It is no longer
# used and must not be included in a distributable app.
rm -f "$RESOURCES/project-root.txt"
chmod +x "$MACOS/TunnelDeck"
codesign --force --deep --sign - "$APP"

echo "✅ Built: $APP"
echo "Open with: open \"$APP\""
