#!/bin/bash
set -euo pipefail

echo "=== TunnelDeck IP check ==="
echo -n "Direct IP:      "
curl -s --max-time 10 https://ifconfig.me || true
echo ""

echo -n "SOCKS proxy IP: "
curl -s --max-time 20 --socks5-hostname 127.0.0.1:25344 https://ifconfig.me || true
echo ""

echo -n "HTTP proxy IP:  "
curl -s --max-time 20 -x http://127.0.0.1:25345 https://ifconfig.me || true
echo ""
