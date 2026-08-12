#!/bin/bash
set -euo pipefail

UI_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$UI_DIR/../.." && pwd)"
APP="$PROJECT_ROOT/dist/TunnelDeck.app"
INFO_PLIST="$APP/Contents/Info.plist"

"$UI_DIR/build_app.sh"

# codesign may attach local provenance metadata after signing. It is not part of
# the app and pkgbuild otherwise serializes it as AppleDouble ._* files.
xattr -cr "$APP" || true
codesign --verify --deep --strict "$APP"

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO_PLIST")"
PACKAGE="$PROJECT_ROOT/dist/TunnelDeck-${VERSION}.pkg"

# This package is intentionally unsigned until a Developer ID Installer
# certificate is configured. The app itself remains ad-hoc signed for local use.
rm -f "$PACKAGE"
COPYFILE_DISABLE=1 pkgbuild \
  --identifier "local.tunneldeck.app" \
  --version "$VERSION" \
  --install-location /Applications \
  --component "$APP" \
  "$PACKAGE"

echo "✅ Installer package: $PACKAGE"
echo "Double-click the .pkg to install TunnelDeck in /Applications."
