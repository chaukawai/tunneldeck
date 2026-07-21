#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
LOG_DIR="$DATA_ROOT/runtime/log"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/tunneldeck-custom-app.log"
APP_PATH="${1:-}"

if [ -z "$APP_PATH" ]; then
  echo "Usage: $0 /Applications/Example.app" >&2
  exit 1
fi

if [ ! -d "$APP_PATH" ] || [ "${APP_PATH##*.}" != "app" ]; then
  echo "Selected path is not a macOS application: $APP_PATH" >&2
  exit 1
fi

"$PROJECT_ROOT/core/start_proxy.sh"

EXEC_NAME="$(defaults read "$APP_PATH/Contents/Info" CFBundleExecutable 2>/dev/null || true)"
if [ -z "$EXEC_NAME" ]; then
  echo "Unable to read the application executable: $APP_PATH" >&2
  exit 1
fi

EXEC_PATH="$APP_PATH/Contents/MacOS/$EXEC_NAME"
if [ ! -x "$EXEC_PATH" ]; then
  echo "Application executable is missing or not executable: $EXEC_PATH" >&2
  exit 1
fi

HTTP_PROXY="http://127.0.0.1:25345" \
HTTPS_PROXY="http://127.0.0.1:25345" \
ALL_PROXY="socks5h://127.0.0.1:25344" \
NO_PROXY="localhost,127.0.0.1,::1,.local" \
http_proxy="http://127.0.0.1:25345" \
https_proxy="http://127.0.0.1:25345" \
all_proxy="socks5h://127.0.0.1:25344" \
no_proxy="localhost,127.0.0.1,::1,.local" \
open -na "$APP_PATH" --args \
  --proxy-server="socks5://127.0.0.1:25344" \
  --proxy-bypass-list="localhost;127.0.0.1;[::1];*.local;<local>" \
  --disable-quic \
  >"$LOG_FILE" 2>&1

echo "Launched $(basename "$APP_PATH" .app) with standard proxy settings."
echo "Compatibility is not verified for this application."
