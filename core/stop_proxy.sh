#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
PIDFILE="$DATA_ROOT/runtime/run/wireproxy.pid"
STATEFILE="$DATA_ROOT/runtime/run/wireproxy.state"
RUNTIME_CONF="$DATA_ROOT/runtime/run/proxy.runtime.conf"
WATCHDOG_SCRIPT="$SCRIPT_DIR/proxy_watchdog.sh"

if [ -x "$WATCHDOG_SCRIPT" ]; then
  "$WATCHDOG_SCRIPT" stop >/dev/null 2>&1 || true
fi

if [ -f "$PIDFILE" ]; then
  PID="$(cat "$PIDFILE")"
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    sleep 1
    if kill -0 "$PID" 2>/dev/null; then
      kill -9 "$PID" 2>/dev/null || true
    fi
    echo "✅ wireproxy stopped: $PID"
  else
    echo "wireproxy pid not running: $PID"
  fi
  rm -f "$PIDFILE"
fi

# Always attempt cleanup for stale/orphan wireproxy.
pkill -f "wireproxy.*$RUNTIME_CONF" 2>/dev/null || true
pkill -f "wireproxy.*proxy.runtime.conf" 2>/dev/null || true

if pgrep -f "wireproxy.*proxy.runtime.conf" >/dev/null 2>&1; then
  REMAIN_PID="$(pgrep -f "wireproxy.*proxy.runtime.conf" | head -n 1 || true)"
  REMAIN_USER="$(ps -p "$REMAIN_PID" -o user= 2>/dev/null | tr -d ' ' || true)"
  echo "⚠️ 仍有 wireproxy 未能停止（PID=${REMAIN_PID} user=${REMAIN_USER}）"
  if [ -n "$REMAIN_USER" ] && [ "$REMAIN_USER" != "$(id -un)" ]; then
    echo "請執行：sudo pkill -f \"wireproxy.*proxy.runtime.conf\""
  fi
fi

rm -f "$STATEFILE" "$RUNTIME_CONF"
