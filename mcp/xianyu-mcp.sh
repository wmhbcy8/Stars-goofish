#!/bin/sh
# 启动闲鱼客服台 MCP server：自动寻找可用的 node（本机可能没装 node，用 AI8 自带运行时）
set -e

DIR=$(cd "$(dirname "$0")" && pwd)

find_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  for p in \
    "$HOME/Library/Application Support/AionUi/aionui/runtime/node"/*/bin/node \
    "/Applications/Ai8Work.app/Contents/Resources/bundled-aioncore/darwin-arm64/managed-resources/node"/*/bin/node \
    "/Applications/闲鱼客服台.app/Contents/Resources/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"; do
    [ -x "$p" ] && { echo "$p"; return 0; }
  done
  return 1
}

NODE_BIN=$(find_node) || { echo "未找到 node，可设置 XIANYU_NODE=/path/to/node" >&2; exit 1; }
exec "$NODE_BIN" "$DIR/xianyu-mcp.js"
