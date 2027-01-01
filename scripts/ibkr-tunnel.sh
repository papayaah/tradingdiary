#!/usr/bin/env bash
#
# ibkr:tunnel — let local dev use the production IB Gateway, so one gateway
# (one login, one weekly 2FA) serves both prod and local. Keep it running while
# you work; it reconnects after network drops, and Ctrl+C closes it.
#
# Usage:
#   npm run ibkr:tunnel
#
# .env.local needs:
#   IBKR_GATEWAY_HOST=127.0.0.1
#   IBKR_GATEWAY_PORT=4003
#   IBKR_CLIENT_ID=101   # distinct from prod's 7 so both can connect at once
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env.deploy ] || { echo "Missing .env.deploy (SSH config)"; exit 1; }
set -a; source .env.deploy; set +a
KEY="${SSH_KEY_PATH/#\~/$HOME}"
REMOTE="${SSH_USER}@${SERVER_IP}"
LOCAL_PORT="${IBKR_TUNNEL_PORT:-4003}"

trap 'exit 0' INT TERM

# Reconnect after network drops. The gateway API is only on the server's internal
# Docker network, and its address changes when the container is recreated, so
# look it up on every connect.
while true; do
  GATEWAY_IP=$(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=15 "$REMOTE" \
    "docker inspect tradingdiary-ibkr --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'" 2>/dev/null || true)
  if [ -n "$GATEWAY_IP" ]; then
    echo "$(date '+%H:%M:%S') Tunnelling localhost:$LOCAL_PORT -> prod IB Gateway ($GATEWAY_IP:4003). Ctrl+C to stop."
    ssh -i "$KEY" -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=4 \
      -L "$LOCAL_PORT:$GATEWAY_IP:4003" "$REMOTE" || true
    echo "$(date '+%H:%M:%S') Tunnel dropped; reconnecting in 3s…"
  else
    echo "$(date '+%H:%M:%S') Server or gateway unreachable; retrying in 10s…"
    sleep 7
  fi
  sleep 3
done
