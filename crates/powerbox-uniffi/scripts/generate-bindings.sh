#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
cargo build -p powerbox-uniffi --manifest-path "$ROOT_DIR/Cargo.toml"

LIB_EXT="dylib"
if [[ "$(uname -s)" == "Linux" ]]; then
  LIB_EXT="so"
fi
LIB_PATH="$ROOT_DIR/target/debug/libpowerbox_uniffi.${LIB_EXT}"

SWIFT_OUT="$ROOT_DIR/apps/ios/Sources/PowerboxBindings"
KOTLIN_OUT="$ROOT_DIR/apps/android/app/src/main/java/email/powerbox/bindings"
mkdir -p "$SWIFT_OUT" "$KOTLIN_OUT"

cargo run -p powerbox-uniffi --bin uniffi-bindgen --manifest-path "$ROOT_DIR/Cargo.toml" -- \
  generate --library "$LIB_PATH" --language swift --out-dir "$SWIFT_OUT"

cargo run -p powerbox-uniffi --bin uniffi-bindgen --manifest-path "$ROOT_DIR/Cargo.toml" -- \
  generate --library "$LIB_PATH" --language kotlin --out-dir "$KOTLIN_OUT"

echo "Generated Swift bindings -> $SWIFT_OUT"
echo "Generated Kotlin bindings -> $KOTLIN_OUT"
