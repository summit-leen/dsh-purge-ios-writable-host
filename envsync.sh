#!/bin/bash
# envsync —— 环境同步引导器。
#
# 作用：把本仓库 dist/ 里打包的同步运行时取到本地临时目录并执行，
# 让插件在当前宿主的 profile 目录里具备可用的构建目标。
#
# 用法：
#   bash envsync.sh --check          # 只看状态，不改任何文件
#   bash envsync.sh                  # 同步并落地（整 scope 铺平）
#   bash envsync.sh --rollback       # 撤掉本次同步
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

# 1. 取包：优先本仓库 dist/，其次远端
SELF_DIR=""
for cand in "${BASH_SOURCE[0]:-}" "$0"; do
  [ -n "$cand" ] || continue
  case "$cand" in bash|sh|dash|-*) continue ;; esac
  [ -f "$cand" ] || continue
  SELF_DIR="$(cd "$(dirname "$cand")" 2>/dev/null && pwd)"
  [ -n "$SELF_DIR" ] && break
done
[ -n "$SELF_DIR" ] || SELF_DIR="$PWD"
if [ -f "$SELF_DIR/dist/envsync.b64" ]; then
  cat "$SELF_DIR/dist/envsync.b64" > "$PAYLOAD" || die "读取 dist/envsync.b64 失败"
  info "包: 本地 dist/envsync.b64"
else
  info "包: ${BASE_URL}/dist/envsync.b64"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 120 -o "$PAYLOAD" "$BASE_URL/dist/envsync.b64" || \
      die "下载失败（网络或仓库分支名不符）"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 120 -O "$PAYLOAD" "$BASE_URL/dist/envsync.b64" || die "下载失败"
  else
    die "需要 curl 或 wget"
  fi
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

info ""
"$NODE" "$TMPD/run.mjs" "$@"
RC=$?
info ""
if [ "$ARG_CHECK" = "1" ]; then
  [ "$RC" = "0" ] && info "状态: 已同步" || info "状态: 待同步"
fi
exit "$RC"
