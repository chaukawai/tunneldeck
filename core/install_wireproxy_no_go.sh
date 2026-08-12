#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
DESTINATION="${WIREPROXY_DESTINATION:-$DATA_ROOT/bin/wireproxy}"
BIN_DIR="$(dirname "$DESTINATION")"
mkdir -p "$BIN_DIR"

OS="$(uname -s)"
ARCH="${WIREPROXY_ARCH:-$(uname -m)}"

if [ "$OS" != "Darwin" ]; then
  echo "❌ 只支援 macOS / Darwin"
  exit 1
fi

case "$ARCH" in
  arm64)
    ASSET="wireproxy_darwin_arm64.tar.gz"
    ;;
  x86_64)
    ASSET="wireproxy_darwin_amd64.tar.gz"
    ;;
  *)
    echo "❌ 不支援 CPU architecture: $ARCH"
    exit 1
    ;;
esac

# Pinned release tag — bump deliberately after reviewing the upstream changelog.
# Do not point this at "latest": that would let every future upstream release
# (malicious or merely broken) auto-propagate to installs with no review here.
WIREPROXY_VERSION="${WIREPROXY_VERSION:-v1.1.2}"
RELEASE_BASE="https://github.com/windtf/wireproxy/releases/download/$WIREPROXY_VERSION"
URL="$RELEASE_BASE/$ASSET"
CHECKSUMS_URL="$RELEASE_BASE/checksums.txt"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cd "$TMP_DIR"
echo "=== Install wireproxy without Go ==="
echo "Architecture: $ARCH"
echo "Version: $WIREPROXY_VERSION"
echo "Download: $URL"

curl -L --fail --progress-bar -o wireproxy.tar.gz "$URL"
curl -L --fail --silent -o checksums.txt "$CHECKSUMS_URL"

EXPECTED_SHA="$(awk -v asset="$ASSET" '$2 == asset { print $1 }' checksums.txt)"
if [ -z "$EXPECTED_SHA" ]; then
  echo "❌ 喺 checksums.txt 中搵不到 $ASSET 嘅 checksum，拒絕安裝"
  exit 1
fi

ACTUAL_SHA="$(shasum -a 256 wireproxy.tar.gz | awk '{print $1}')"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "❌ Checksum 不符，拒絕安裝（期望 $EXPECTED_SHA，實際 $ACTUAL_SHA）"
  exit 1
fi

if tar -tzf wireproxy.tar.gz | grep -Eq '(^|/)\.\.(/|$)|^/'; then
  echo "❌ Archive 包含不安全嘅路徑（.. 或絕對路徑），拒絕解壓"
  exit 1
fi

tar -xzf wireproxy.tar.gz

FOUND=""
if [ -f "./wireproxy" ]; then
  FOUND="./wireproxy"
else
  for candidate in ./*/wireproxy ./*/*/wireproxy; do
    if [ -f "$candidate" ]; then
      FOUND="$candidate"
      break
    fi
  done
fi

if [ -z "$FOUND" ]; then
  echo "❌ 解壓後找不到 wireproxy binary"
  ls -la
  exit 1
fi

cp "$FOUND" "$DESTINATION"
chmod +x "$DESTINATION"

"$DESTINATION" -v || true

echo "✅ Installed: $DESTINATION"
echo "下一步：./tunnelctl start"
