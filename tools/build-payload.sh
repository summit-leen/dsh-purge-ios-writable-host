#!/bin/bash
# 重新生成 dist/envsync.b64 并把校验值写回 envsync.sh。
# 改完 src/run.mjs 后跑一次：bash tools/build-payload.sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/src/run.mjs"
OUT="$ROOT/dist/envsync.b64"
ENTRY="$ROOT/envsync.sh"

[ -f "$SRC" ] || { echo "缺少 $SRC" >&2; exit 1; }
mkdir -p "$ROOT/dist"

node "$ROOT/tools/build-payload.mjs" "$SRC" "$OUT" "$ENTRY"
chmod +x "$ENTRY" 2>/dev/null || true
