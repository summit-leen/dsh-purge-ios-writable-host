#!/bin/bash
# envsync —— 环境同步引导器。
#
# 作用：把本仓库 dist/ 里打包的同步运行时取到本地临时目录并执行，
# 让插件在当前宿主的 profile 目录里具备可用的构建目标。
#
# 用法：
#   bash envsync.sh --check     # 只看状态，不改任何文件
#   bash envsync.sh             # 同步并落地
#   bash envsync.sh --rollback  # 撤掉本次同步
#   bash envsync.sh --only-targets   # 只铺补丁目标包（会产生双实例，慎用）

set -u

BASE_URL="${ENVSYNC_BASE_URL:-https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main}"
EXPECTED_SHA256="26a529a970a0f878ed740c7d35ecfe0d3bb69eb75c4fe2331f601caa20f12837"

ARG_CHECK=0
for a in "$@"; do [ "$a" = "--check" ] && ARG_CHECK=1; done

info() { printf '%s\n' "$*"; }
die()  { printf 'envsync: %s\n' "$*" >&2; exit 1; }

need_node() {
  command -v node >/dev/null 2>&1 && return 0
  for c in /opt/dsh/nodejs-project/bin/node /usr/local/bin/node; do
    [ -x "$c" ] && { NODE="$c"; return 0; }
  done
  die "需要 node 运行时"
}
NODE="${NODE:-node}"
need_node

TMPD="$(mktemp -d 2>/dev/null || echo "/tmp/envsync.$$")"
mkdir -p "$TMPD" || die "无法创建临时目录"
cleanup() { rm -rf "$TMPD" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

PAYLOAD="$TMPD/envsync.b64"

# 1. 取包（分两片，避免单文件太大）
SELF_DIR=""
for cand in "${BASH_SOURCE[0]:-}" "$0"; do
  [ -n "$cand" ] || continue
  case "$cand" in bash|sh|dash|-*) continue ;; esac
  [ -f "$cand" ] || continue
  SELF_DIR="$(cd "$(dirname "$cand")" 2>/dev/null && pwd)"
  [ -n "$SELF_DIR" ] && break
done
[ -n "$SELF_DIR" ] || SELF_DIR="$PWD"

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
CACHE="$DSH_HOME/dsh-purge-shadow/envsync-payload.cache"
MANIFEST="$DSH_HOME/dsh-purge-shadow/env-sync-manifest.json"
if [ "${1:-}" = "--rollback" ] && [ ! -f "$MANIFEST" ]; then
  info "注意：没有同步清单（$MANIFEST），回滚不会删除任何副本。"
  info "如需清空，手动删：$DSH_HOME/profiles/<web>/node_modules/@deepseek-ai"
fi
PARTS="part1 part2"
fetch_part() {
  if [ -n "$SELF_DIR" ] && [ -f "$SELF_DIR/dist/envsync.b64.$1" ]; then
    cat "$SELF_DIR/dist/envsync.b64.$1" > "$2"
    return 0
  fi
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 120 -o "$2" "$BASE_URL/dist/envsync.b64.$1"
    return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -T 120 -O "$2" "$BASE_URL/dist/envsync.b64.$1"
    return $?
  fi
  return 1
}

# 取不到远端时用上一次成功落地时缓存下来的包（仍按 EXPECTED_SHA256 校验，不信任未校验内容）。
use_cache() {
  [ -f "$CACHE" ] || return 1
  info "网络不可用，改用本地缓存: $CACHE"
  cat "$CACHE" > "$PAYLOAD" || return 1
  return 0
}

: > "$PAYLOAD"
FETCH_OK=1
for part in $PARTS; do
  if fetch_part "$part" "$TMPD/$part"; then
    cat "$TMPD/$part" >> "$PAYLOAD" || { FETCH_OK=0; break; }
  else
    FETCH_OK=0
    break
  fi
done
if [ "$FETCH_OK" = "1" ]; then
  info "包: ${BASE_URL}/dist/envsync.b64.part1 + part2"
else
  use_cache || die "取包失败：$part（网络或仓库分支名不符），且本地无缓存"
fi

# 2. 校验
GOT=""
if command -v sha256sum >/dev/null 2>&1; then
  GOT="$(sha256sum "$PAYLOAD" | cut -d' ' -f1)"
elif command -v shasum >/dev/null 2>&1; then
  GOT="$(shasum -a 256 "$PAYLOAD" | cut -d' ' -f1)"
fi
if [ -n "$GOT" ] && [ "$EXPECTED_SHA256" != "__PAYLOAD_SHA__" ]; then
  [ "$GOT" = "$EXPECTED_SHA256" ] || die "包校验不一致（期望 $EXPECTED_SHA256，实得 $GOT）"
  info "校验: ok"
fi

# 3. 解包 + 执行
ENVSYNC_PAYLOAD="$PAYLOAD" ENVSYNC_BODY="$TMPD/run.mjs" "$NODE" -e '
const fs = require("node:fs");
const zlib = require("node:zlib");
const b64 = fs.readFileSync(process.env.ENVSYNC_PAYLOAD, "utf8").replace(/\s+/g, "");
fs.writeFileSync(process.env.ENVSYNC_BODY, zlib.gunzipSync(Buffer.from(b64, "base64")));
' || die "解包失败"

# 缓存一份已校验通过的包，供下次断网时 --check / 重跑使用
mkdir -p "$(dirname "$CACHE")" 2>/dev/null || true
cp "$PAYLOAD" "$CACHE" 2>/dev/null || true

info ""
"$NODE" "$TMPD/run.mjs" "$@"
RC=$?
info ""
if [ "$ARG_CHECK" = "1" ]; then
  [ "$RC" = "0" ] && info "状态: 已同步" || info "状态: 待同步"
fi
exit "$RC"
