#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
WATCHDOG_PIDFILE="$DATA_ROOT/runtime/run/wireproxy_watchdog.pid"
WATCHDOG_LOG="$DATA_ROOT/runtime/log/wireproxy_watchdog.log"
STATEFILE="$DATA_ROOT/runtime/run/wireproxy.state"
START_SCRIPT="$SCRIPT_DIR/start_proxy.sh"
INTERVAL="${WATCHDOG_INTERVAL_SECONDS:-5}"
FAIL_THRESHOLD="${WATCHDOG_FAIL_THRESHOLD:-2}"

is_watchdog_running() {
  if [ -f "$WATCHDOG_PIDFILE" ]; then
    local pid
    pid="$(cat "$WATCHDOG_PIDFILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  pgrep -f "$SCRIPT_DIR/proxy_watchdog.sh loop" >/dev/null 2>&1
}

watchdog_loop() {
  local fail_count=0
  local reason=""

  while true; do
    reason=""

    if ! pgrep -f "$DATA_ROOT/bin/wireproxy" >/dev/null 2>&1; then
      reason="wireproxy_process_down"
    elif ! nc -z 127.0.0.1 25344 >/dev/null 2>&1; then
      reason="socks5_port_down"
    else
      proxy_ip="$(curl -s --max-time 6 --socks5-hostname 127.0.0.1:25344 https://ifconfig.me || true)"
      if [ -z "$proxy_ip" ]; then
        reason="proxy_ip_unreachable"
      fi
    fi

    if [ -n "$reason" ]; then
      fail_count=$((fail_count + 1))
      echo "[$(date '+%F %T')] fail_count=$fail_count reason=$reason" >> "$WATCHDOG_LOG"
    else
      fail_count=0
    fi

    if [ "$fail_count" -ge "$FAIL_THRESHOLD" ]; then
      wg_conf=""
      if [ -f "$STATEFILE" ]; then
        wg_conf="$(awk -F'=' '/^wg_conf=/{print $2; exit}' "$STATEFILE" 2>/dev/null || true)"
      fi

      echo "[$(date '+%F %T')] restart wireproxy triggered" >> "$WATCHDOG_LOG"
      if [ -n "$wg_conf" ]; then
        DISABLE_WATCHDOG=1 VPN_WG_CONF="$wg_conf" "$START_SCRIPT" >> "$WATCHDOG_LOG" 2>&1 || true
      else
        DISABLE_WATCHDOG=1 "$START_SCRIPT" >> "$WATCHDOG_LOG" 2>&1 || true
      fi
      fail_count=0
    fi

    sleep "$INTERVAL"
  done
}

start_watchdog() {
  if is_watchdog_running; then
    echo "watchdog already running: $(cat "$WATCHDOG_PIDFILE")"
    return 0
  fi

  nohup "$0" loop >> "$WATCHDOG_LOG" 2>&1 &
  echo $! > "$WATCHDOG_PIDFILE"
  echo "watchdog started: $(cat "$WATCHDOG_PIDFILE")"
}

stop_watchdog() {
  stopped_any=0
  if is_watchdog_running; then
    if [ -f "$WATCHDOG_PIDFILE" ]; then
      pid="$(cat "$WATCHDOG_PIDFILE" 2>/dev/null || true)"
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
        sleep 1
        if kill -0 "$pid" 2>/dev/null; then
          kill -9 "$pid" 2>/dev/null || true
        fi
        stopped_any=1
      fi
    fi

    for loop_pid in $(pgrep -f "$SCRIPT_DIR/proxy_watchdog.sh loop" || true); do
      kill "$loop_pid" 2>/dev/null || true
      sleep 1
      if kill -0 "$loop_pid" 2>/dev/null; then
        kill -9 "$loop_pid" 2>/dev/null || true
      fi
      stopped_any=1
    done
  fi
  rm -f "$WATCHDOG_PIDFILE"
  if [ "$stopped_any" -eq 1 ]; then
    echo "watchdog stopped"
  else
    echo "watchdog not running"
  fi
}

status_watchdog() {
  if is_watchdog_running; then
    echo "watchdog running: $(cat "$WATCHDOG_PIDFILE")"
  else
    echo "watchdog stopped"
  fi
}

case "${1:-start}" in
  start)
    start_watchdog
    ;;
  stop)
    stop_watchdog
    ;;
  status)
    status_watchdog
    ;;
  loop)
    watchdog_loop
    ;;
  *)
    echo "Usage: $0 {start|stop|status}"
    exit 1
    ;;
esac
