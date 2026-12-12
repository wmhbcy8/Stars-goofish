#!/usr/bin/env bash
# 一条命令出三份安装包：mac arm64 / mac x64 / Windows x64
#
#   ./tools/build-release.sh              # 全打
#   ./tools/build-release.sh mac-arm64    # 只打苹果芯（本机开发用）
#   ./tools/build-release.sh win-x64      # 只打 Windows
#
# 为什么要这么绕：better-sqlite3 是原生模块，包里那份 .node 必须和目标平台、
# 架构、Electron ABI 完全对得上。在 mac 上没法给 Windows 编译原生模块（没有 MSVC），
# 所以流程是：
#   1) 从 npmmirror 下 better-sqlite3 官方预编译包（electron-v<ABI>-<plat>-<arch>.tar.gz）
#   2) 每打一个平台之前，把 node_modules 里那份 .node 换成对应平台的
#   3) 打完还原本机那份，别把开发环境搞坏（trap 保证中途失败也会还原）
# 对应 package.json 里 "npmRebuild": false —— 别让 electron-builder 自己去编译覆盖。
set -euo pipefail
cd "$(dirname "$0")/.."

NODE="${NODE:-node}"
PLATS=("$@"); [ ${#PLATS[@]} -eq 0 ] && PLATS=(mac-arm64 mac-x64 win-x64)

# 国内直连 GitHub 很慢，默认走 npmmirror 镜像；有专线可以自己覆盖这两个变量
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
export CSC_IDENTITY_AUTO_DISCOVERY="${CSC_IDENTITY_AUTO_DISCOVERY:-false}"   # 没证书就别卡在签名上

ELEC=$("$NODE" -p "require('./node_modules/electron/package.json').version")
BSQ=$("$NODE" -p "require('./node_modules/better-sqlite3/package.json').version")
ABI=$("$NODE" -p "require('node-abi').getAbi('$ELEC','electron')")
CACHE="${BSQ_CACHE:-/tmp/bsq-$BSQ-e$ABI}"
MOD=node_modules/better-sqlite3/build/Release/better_sqlite3.node

echo "electron $ELEC (ABI $ABI) · better-sqlite3 $BSQ · 缓存 $CACHE"
[ -f "$MOD" ] || { echo "找不到 $MOD，先跑 npm install"; exit 1; }
mkdir -p "$CACHE"; cp "$MOD" "$CACHE/host.node"

fetch() { # $1 = darwin-arm64 | darwin-x64 | win32-x64
  local key="$1" dir="$CACHE/$1"
  [ -f "$dir/build/Release/better_sqlite3.node" ] && return 0
  mkdir -p "$dir"
  local url="https://registry.npmmirror.com/-/binary/better-sqlite3/v$BSQ/better-sqlite3-v$BSQ-electron-v$ABI-$key.tar.gz"
  echo "→ 下载 better-sqlite3 $key"
  curl -sSL --retry 3 --max-time 240 "$url" | tar xz -C "$dir"
  [ -f "$dir/build/Release/better_sqlite3.node" ] || { echo "预编译包下载失败：$url"; exit 1; }
}

restore() { cp "$CACHE/host.node" "$MOD" 2>/dev/null || true; }
trap restore EXIT

build() { # $1 = 平台包名，$2 = better-sqlite3 预编译包名，剩下是 electron-builder 参数
  local label="$1" pre="$2"; shift 2
  fetch "$pre"
  cp "$CACHE/$pre/build/Release/better_sqlite3.node" "$MOD"
  echo "→ 打包 $label"
  local log rc=0
  log="$(mktemp)"
  # 直接跑 cli.js：Windows 上 node_modules/.bin/electron-builder 是 bash 脚本，
  # 用 node 去执行它会报 SyntaxError
  "$NODE" ./node_modules/electron-builder/cli.js --publish never "$@" >"$log" 2>&1 || rc=$?
  grep -E "• (packaging|building)|error|Error" "$log" | tail -8 || true
  if [ "$rc" -ne 0 ]; then
    echo "打包失败（$label），最后 30 行："
    tail -30 "$log"
    rm -f "$log"; restore; return "$rc"
  fi
  rm -f "$log"
  restore
}

for p in "${PLATS[@]}"; do
  case "$p" in
    mac-arm64) build mac-arm64 darwin-arm64 --mac dmg --arm64 -c.mac.target=dmg ;;
    mac-x64)   build mac-x64   darwin-x64   --mac dmg --x64   -c.mac.target=dmg ;;
    win-x64)   build win-x64   win32-x64    --win nsis --x64  -c.win.target=nsis ;;
    *) echo "不认识的平台：$p（可选 mac-arm64 / mac-x64 / win-x64）"; exit 1 ;;
  esac
done

echo
echo "== 产物 =="
# 只打一个平台时另一边的通配符是空的，别让 set -e 在这里误判成失败
{ ls -lh release/*.dmg release/*.exe 2>/dev/null || ls -lh release/ 2>/dev/null; } || true
echo "== 校验 =="
shasum -a 256 release/*.dmg release/*.exe 2>/dev/null || true
