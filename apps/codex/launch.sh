#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
LOG_DIR="$PROJECT_ROOT/runtime/log"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/codex-vpn.log"

"$PROJECT_ROOT/core/start_proxy.sh"

CODEX_APP="${CODEX_APP:-/Applications/Codex.app}"

if [ ! -d "$CODEX_APP" ]; then
  echo "❌ 找不到 Codex app: $CODEX_APP"
  echo "請用 CODEX_APP 指定，例如："
  echo "CODEX_APP=\"/Applications/YourCodex.app\" $0"
  exit 1
fi

EXEC_NAME="$(defaults read "$CODEX_APP/Contents/Info" CFBundleExecutable 2>/dev/null || true)"
if [ -z "$EXEC_NAME" ]; then
  echo "❌ 讀不到 CFBundleExecutable: $CODEX_APP"
  exit 1
fi

EXEC_PATH="$CODEX_APP/Contents/MacOS/$EXEC_NAME"
if [ ! -x "$EXEC_PATH" ]; then
  echo "❌ Codex executable 不存在或不可執行: $EXEC_PATH"
  exit 1
fi

echo "=== Launch Codex via Surfshark proxy ==="
echo "App: $CODEX_APP"
echo "Exec: $EXEC_PATH"
echo "SOCKS5: 127.0.0.1:25344"
echo "HTTP:   127.0.0.1:25345"
echo ""

# Existing Codex session may ignore new proxy flags and print:
# "Opening in existing browser session."
# Always close old instances first so proxy settings apply to a fresh process.
if pgrep -f "/Applications/Codex.app|Codex Framework|codex app-server" >/dev/null 2>&1; then
  echo "偵測到現有 Codex session，先關閉再重開..."
  pkill -f "/Applications/Codex.app" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! pgrep -f "/Applications/Codex.app|Codex Framework|codex app-server" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

launch_codex() {
  HTTP_PROXY="http://127.0.0.1:25345" \
  HTTPS_PROXY="http://127.0.0.1:25345" \
  ALL_PROXY="socks5h://127.0.0.1:25344" \
  NO_PROXY="localhost,127.0.0.1,::1,.local" \
  http_proxy="http://127.0.0.1:25345" \
  https_proxy="http://127.0.0.1:25345" \
  all_proxy="socks5h://127.0.0.1:25344" \
  no_proxy="localhost,127.0.0.1,::1,.local" \
  open -na "$CODEX_APP" --args \
    --proxy-server="socks5://127.0.0.1:25344" \
    --proxy-bypass-list="localhost;127.0.0.1;[::1];*.local;<local>" \
    --disable-quic \
    --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1, EXCLUDE *.local" \
    >"$LOG_FILE" 2>&1 || true
  sleep 5
}

launch_codex
APP_PID="$(pgrep -f "$EXEC_PATH" | head -n 1 || true)"

if [ -z "$APP_PID" ]; then
  echo "Codex 啟動後立即退出，重試一次..."
  launch_codex
  APP_PID="$(pgrep -f "$EXEC_PATH" | head -n 1 || true)"
fi

if [ -z "$APP_PID" ]; then
  echo "Codex 仍然無法保持運行，請檢查 $LOG_FILE"
  exit 1
fi

echo "Codex started with PID=$APP_PID. Log: $LOG_FILE"
