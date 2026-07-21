#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_ROOT="${TUNNELDECK_DATA_DIR:-$PROJECT_ROOT}"
INTERVAL_SECONDS=5
TOTAL_SECONDS=30
LOOPS=$((TOTAL_SECONDS / INTERVAL_SECONDS))

echo "=== Codex VPN 30s Observe ==="
echo "interval=${INTERVAL_SECONDS}s total=${TOTAL_SECONDS}s"
echo ""

for i in $(seq 1 "$LOOPS"); do
  ts="$(date '+%H:%M:%S')"
  wireproxy_pid="$(pgrep -f "$DATA_ROOT/bin/wireproxy" | head -n 1 || true)"
  codex_pid="$(pgrep -f "/Applications/Codex.app/Contents/MacOS/Codex" | head -n 1 || true)"
  proxy_ip="$(curl -s --max-time 4 --socks5-hostname 127.0.0.1:25344 https://ifconfig.me || true)"
  local_links="$( (lsof -nP -iTCP -sTCP:ESTABLISHED 2>/dev/null | rg "Codex.*127.0.0.1:25344|wireproxy.*127.0.0.1:25344" -n || true) | wc -l | tr -d ' ' )"

  [ -z "$wireproxy_pid" ] && wireproxy_pid="down"
  [ -z "$codex_pid" ] && codex_pid="down"
  [ -z "$proxy_ip" ] && proxy_ip="unreachable"

  echo "[$ts] sample $i/$LOOPS | wireproxy=$wireproxy_pid | codex=$codex_pid | proxy_ip=$proxy_ip | local_links=$local_links"

  if [ "$i" -lt "$LOOPS" ]; then
    sleep "$INTERVAL_SECONDS"
  fi
done

echo ""
echo "=== Observe done ==="
