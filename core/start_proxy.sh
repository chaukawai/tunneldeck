#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
RUNTIME_DIR="$DATA_ROOT/runtime"
PIDFILE="$RUNTIME_DIR/run/wireproxy.pid"
LOGFILE="$RUNTIME_DIR/log/wireproxy.log"
LOCAL_WIREPROXY="$DATA_ROOT/bin/wireproxy"
case "$(uname -m)" in
  arm64) BUNDLED_WIREPROXY="$PROJECT_ROOT/bin/wireproxy-arm64" ;;
  x86_64) BUNDLED_WIREPROXY="$PROJECT_ROOT/bin/wireproxy-x86_64" ;;
  *) BUNDLED_WIREPROXY="" ;;
esac
RUNTIME_CONF="$RUNTIME_DIR/run/proxy.runtime.conf"
STATEFILE="$RUNTIME_DIR/run/wireproxy.state"
WATCHDOG_SCRIPT="$SCRIPT_DIR/proxy_watchdog.sh"

mkdir -p "$RUNTIME_DIR/run" "$RUNTIME_DIR/log"
cd "$PROJECT_ROOT"

echo "=== TunnelDeck Surfshark proxy start ==="

if [ -x "$LOCAL_WIREPROXY" ]; then
  WIREPROXY="$LOCAL_WIREPROXY"
elif [ -n "$BUNDLED_WIREPROXY" ] && [ -x "$BUNDLED_WIREPROXY" ]; then
  WIREPROXY="$BUNDLED_WIREPROXY"
elif command -v wireproxy >/dev/null 2>&1; then
  WIREPROXY="$(command -v wireproxy)"
else
  echo "❌ 找不到 wireproxy"
  echo "請先執行：./tunnelctl install"
  echo "呢個 installer 會下載 macOS 預編譯 binary，不需要安裝 Go。"
  exit 1
fi

echo "wireproxy: $WIREPROXY"

REGION_RAW="${VPN_REGION:-}"
REGION="$(printf '%s' "$REGION_RAW" | tr '[:upper:]' '[:lower:]')"

if [ -z "$REGION" ] || [ -z "${VPN_WG_CONF:-}" ]; then
  echo "❌ A VPN profile ID and imported WireGuard config are required." >&2
  echo "Import a VPN config in TunnelDeck before starting the tunnel." >&2
  exit 1
fi
WG_CONF="$VPN_WG_CONF"

if [ ! -f "$WG_CONF" ]; then
  echo "❌ 找不到 WireGuard config: $WG_CONF"
  echo "Please import this VPN profile again in TunnelDeck."
  exit 1
fi

PRIVATE_KEY="$(awk -F'=' '/^[[:space:]]*PrivateKey[[:space:]]*=/{gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' "$WG_CONF")"
if [ -z "$PRIVATE_KEY" ]; then
  echo "❌ $WG_CONF 缺少 PrivateKey"
  exit 1
fi

if [ "$PRIVATE_KEY" = "<insert_your_private_key_here>" ]; then
  echo "❌ $WG_CONF 仍然使用 placeholder PrivateKey"
  echo "請到 Surfshark Manual setup -> Router -> WireGuard 下載真實 config。"
  exit 1
fi

# Reuse a healthy tunnel for additional apps. Never switch region underneath
# apps that are already using the shared proxy.
if [ -f "$PIDFILE" ]; then
  ACTIVE_PID="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "$ACTIVE_PID" ] && kill -0 "$ACTIVE_PID" 2>/dev/null; then
    ACTIVE_REGION="$(awk -F'=' '/^region=/{print $2; exit}' "$STATEFILE" 2>/dev/null || true)"
    if [ "$ACTIVE_REGION" != "$REGION" ]; then
      echo "❌ Tunnel is already running in region: ${ACTIVE_REGION:-unknown}" >&2
      echo "Stop the shared tunnel before switching to region: $REGION" >&2
      exit 1
    fi

    SOCKS_READY=1
    HTTP_READY=1
    if command -v nc >/dev/null 2>&1; then
      nc -z 127.0.0.1 25344 >/dev/null 2>&1 || SOCKS_READY=0
      nc -z 127.0.0.1 25345 >/dev/null 2>&1 || HTTP_READY=0
    fi

    if [ "$SOCKS_READY" -eq 1 ] && [ "$HTTP_READY" -eq 1 ]; then
      echo "✅ Reusing shared tunnel (PID: $ACTIVE_PID, region: $REGION)"
      echo "✅ SOCKS5 proxy: 127.0.0.1:25344"
      echo "✅ HTTP proxy:   127.0.0.1:25345"
      if [ "${DISABLE_WATCHDOG:-0}" != "1" ] && [ -x "$WATCHDOG_SCRIPT" ]; then
        "$WATCHDOG_SCRIPT" start >/dev/null 2>&1 || true
      fi
      exit 0
    fi

    echo "⚠️ Existing tunnel is unhealthy; restarting region: $REGION"
  fi
fi

cat > "$RUNTIME_CONF" <<EOF
WGConfig = $WG_CONF

[Socks5]
BindAddress = 127.0.0.1:25344

[http]
BindAddress = 127.0.0.1:25345
EOF

# Prevent race where stale watchdog loop respawns wireproxy during startup.
if [ -x "$WATCHDOG_SCRIPT" ]; then
  "$WATCHDOG_SCRIPT" stop >/dev/null 2>&1 || true
fi

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  OLD_PID="$(cat "$PIDFILE")"
  echo "偵測到現有 wireproxy (PID: $OLD_PID)，先重啟以套用 region 設定..."
  kill "$OLD_PID" 2>/dev/null || true
  sleep 1
  if kill -0 "$OLD_PID" 2>/dev/null; then
    kill -9 "$OLD_PID" 2>/dev/null || true
  fi
fi

# Handle stale pidfile / orphan processes that still hold proxy ports.
for stale_pid in $(pgrep -f "wireproxy.*$RUNTIME_CONF" || true); do
  if ps -p "$stale_pid" >/dev/null 2>&1; then
    stale_user="$(ps -p "$stale_pid" -o user= 2>/dev/null | tr -d ' ' || true)"
    if [ -n "$stale_user" ] && [ "$stale_user" != "$(id -un)" ]; then
      echo "❌ 偵測到非當前使用者的 wireproxy（PID=${stale_pid}, user=${stale_user}）"
      echo "請先執行：sudo pkill -f \"wireproxy.*proxy.runtime.conf\""
      echo "再重試：./tunnelctl start"
      exit 1
    fi
    echo "清理殘留 wireproxy: $stale_pid"
    kill "$stale_pid" 2>/dev/null || true
    sleep 1
    if kill -0 "$stale_pid" 2>/dev/null; then
      kill -9 "$stale_pid" 2>/dev/null || true
    fi
  fi
done

# If ports are occupied by non-wireproxy processes, fail with explicit owner info.
for port in 25344 25345; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    holder_pid="$(lsof -t -nP -iTCP:"$port" -sTCP:LISTEN | head -n 1 || true)"
    holder_cmd="$(ps -p "$holder_pid" -o command= 2>/dev/null || true)"
    if ! printf '%s' "$holder_cmd" | rg "wireproxy" >/dev/null 2>&1; then
      echo "❌ Port $port 已被其他程序佔用：PID=$holder_pid"
      echo "Command: $holder_cmd"
      exit 1
    fi
  fi
done

rm -f "$PIDFILE"
nohup "$WIREPROXY" -c "$RUNTIME_CONF" > "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
printf 'wg_conf=%s\nregion=%s\n' "$WG_CONF" "$REGION" > "$STATEFILE"
sleep 2

if ! kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "❌ wireproxy 啟動失敗，請睇 log：$LOGFILE"
  tail -50 "$LOGFILE" 2>/dev/null || true
  exit 1
fi

if command -v nc >/dev/null 2>&1; then
  if ! nc -z 127.0.0.1 25344 >/dev/null 2>&1; then
    echo "❌ SOCKS5 127.0.0.1:25344 未就緒，請檢查 $LOGFILE"
    exit 1
  fi
  if ! nc -z 127.0.0.1 25345 >/dev/null 2>&1; then
    echo "❌ HTTP 127.0.0.1:25345 未就緒，請檢查 $LOGFILE"
    exit 1
  fi
fi

echo "✅ Region: $REGION"
echo "✅ WG config: $WG_CONF"
echo "✅ SOCKS5 proxy: 127.0.0.1:25344"
echo "✅ HTTP proxy:   127.0.0.1:25345"
echo ""
echo "=== IP check ==="
echo -n "Direct IP: "; curl -s --max-time 10 https://ifconfig.me || true; echo ""
PROXY_IP="$(curl -s --max-time 20 --socks5-hostname 127.0.0.1:25344 https://ifconfig.me || true)"
echo "Proxy IP:  $PROXY_IP"

if ! kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "❌ wireproxy 啟動後很快退出，請睇 log：$LOGFILE"
  tail -50 "$LOGFILE" 2>/dev/null || true
  exit 1
fi

if [ -z "$PROXY_IP" ]; then
  echo "❌ 未能經 SOCKS5 取得 Proxy IP，視為 VPN 未連通。"
  echo "請檢查 ${WG_CONF} 或網路環境。"
  exit 1
fi

echo ""
echo "注意：Direct IP 應該係公司 IP；Proxy IP 應該係 Surfshark IP。"

if [ "${DISABLE_WATCHDOG:-0}" != "1" ] && [ -x "$WATCHDOG_SCRIPT" ]; then
  "$WATCHDOG_SCRIPT" start >/dev/null 2>&1 || true
  echo "✅ Wireproxy watchdog: enabled"
fi
