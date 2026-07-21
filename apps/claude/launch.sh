#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
LOG_DIR="$DATA_ROOT/runtime/log"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/claude-vpn.log"

"$PROJECT_ROOT/core/start_proxy.sh"

CLAUDE_APP="${CLAUDE_APP:-/Applications/Claude.app}"

if [ ! -d "$CLAUDE_APP" ]; then
  echo "❌ 找不到 Claude app: $CLAUDE_APP"
  echo "請用 CLAUDE_APP 指定，例如："
  echo "CLAUDE_APP=\"/Applications/YourClaude.app\" $0"
  exit 1
fi

EXEC_NAME="$(defaults read "$CLAUDE_APP/Contents/Info" CFBundleExecutable 2>/dev/null || true)"
if [ -z "$EXEC_NAME" ]; then
  echo "❌ 讀不到 CFBundleExecutable: $CLAUDE_APP"
  exit 1
fi

EXEC_PATH="$CLAUDE_APP/Contents/MacOS/$EXEC_NAME"
if [ ! -x "$EXEC_PATH" ]; then
  echo "❌ Claude executable 不存在或不可執行: $EXEC_PATH"
  exit 1
fi

echo "=== Launch Claude via Surfshark proxy ==="
echo "App: $CLAUDE_APP"
echo "Exec: $EXEC_PATH"
echo "SOCKS5: 127.0.0.1:25344"
echo "HTTP:   127.0.0.1:25345"
echo ""

# Existing Claude session may ignore new proxy flags.
# Always close old instances first so proxy settings apply to a fresh process.
if pgrep -f "/Applications/Claude.app|Claude Helper" >/dev/null 2>&1; then
  echo "偵測到現有 Claude session，先關閉再重開..."
  pkill -f "/Applications/Claude.app" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! pgrep -f "/Applications/Claude.app|Claude Helper" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

# --no-sandbox: Claude's macOS network sandbox blocks its renderer/network
# processes from opening loopback connections, so the proxy-server flag
# above fails silently with net::ERR_PROXY_CONNECTION_FAILED without it.
#
# --host-resolver-rules is intentionally omitted here (unlike Codex): under
# Claude's concurrent growthbook/telemetry request volume it made the SOCKS5
# tunnel fail intermittently with net::ERR_PROXY_CONNECTION_FAILED. Without
# it, Chromium still tunnels the connection itself through the SOCKS5 proxy;
# only the DNS lookup happens locally.
launch_claude() {
  HTTP_PROXY="http://127.0.0.1:25345" \
  HTTPS_PROXY="http://127.0.0.1:25345" \
  ALL_PROXY="socks5h://127.0.0.1:25344" \
  NO_PROXY="localhost,127.0.0.1,::1,.local" \
  http_proxy="http://127.0.0.1:25345" \
  https_proxy="http://127.0.0.1:25345" \
  all_proxy="socks5h://127.0.0.1:25344" \
  no_proxy="localhost,127.0.0.1,::1,.local" \
  open -na "$CLAUDE_APP" --args \
    --proxy-server="socks5://127.0.0.1:25344" \
    --proxy-bypass-list="localhost;127.0.0.1;[::1];*.local;<local>" \
    --disable-quic \
    --no-sandbox \
    >"$LOG_FILE" 2>&1 || true
  sleep 5
}

launch_claude
APP_PID="$(pgrep -f "$EXEC_PATH" | head -n 1 || true)"

if [ -z "$APP_PID" ]; then
  echo "Claude 啟動後立即退出，重試一次..."
  launch_claude
  APP_PID="$(pgrep -f "$EXEC_PATH" | head -n 1 || true)"
fi

if [ -z "$APP_PID" ]; then
  echo "Claude 仍然無法保持運行，請檢查 $LOG_FILE"
  exit 1
fi

echo "Claude started with PID=$APP_PID. Log: $LOG_FILE"
