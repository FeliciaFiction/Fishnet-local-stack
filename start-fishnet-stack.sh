#!/usr/bin/env bash

set -euo pipefail

PORT="${1:-9665}"
FISHNET_ARGS="${FISHNET_ARGS:---no-conf run}"

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FISHNET_BIN="$HOME/git/Fishnet-local-stack/fishnet"

if [[ ! -x "$FISHNET_BIN" ]]; then
  echo "fishnet executable was not found or is not executable at $FISHNET_BIN" >&2
  exit 1
fi

export PORT="$PORT"
export FISHNET_AUTOSTART="1"
export FISHNET_BIN="$FISHNET_BIN"
export FISHNET_ENDPOINT="http://localhost:$PORT/fishnet"
export FISHNET_ARGS="$FISHNET_ARGS"

echo "Starting Fishnet Private Stack"
echo "Project: $PROJECT_ROOT"
echo "Endpoint: $FISHNET_ENDPOINT"
echo "Fishnet: $FISHNET_BIN $FISHNET_ARGS"

cd "$PROJECT_ROOT"

npm start
