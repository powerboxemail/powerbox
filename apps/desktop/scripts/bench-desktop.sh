#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
BIN="$ROOT_DIR/target/release/powerbox-desktop"

if [[ ! -x "$BIN" ]]; then
  echo "Building release binary..."
  cargo build --release -p powerbox-desktop --manifest-path "$ROOT_DIR/Cargo.toml"
fi

BIN_BYTES=$(stat -f%z "$BIN" 2>/dev/null || stat -c%s "$BIN")
BIN_MB=$(awk "BEGIN { printf \"%.2f\", $BIN_BYTES / 1048576 }")

echo "=== Powerbox Native Desktop Benchmark ==="
echo "Binary path : $BIN"
echo "Binary size : ${BIN_MB} MiB (stripped thin-LTO native binary vs ~250+ MiB Electron)"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

POWERBOX_DB_PATH="$TMP_DIR/bench.db" \
POWERBOX_CREDENTIAL_FILE="$TMP_DIR/creds.json" \
"$BIN" >/dev/null 2>&1 &
PID=$!

sleep 1.2
if kill -0 "$PID" 2>/dev/null; then
  RSS_KB=$(ps -o rss= -p "$PID" | tr -d ' ')
  RSS_MB=$(awk "BEGIN { printf \"%.2f\", $RSS_KB / 1024 }")
  echo "Idle RSS    : ${RSS_MB} MiB (PID $PID)"
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
else
  echo "Process exited before RSS sample (headless session?)."
fi
