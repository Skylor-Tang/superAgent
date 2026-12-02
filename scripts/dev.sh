#!/bin/sh
# 启动监督台。用法：sh scripts/dev.sh [port] [stateDir]
#
# 默认端口 8888：本机 8787 常被其它项目占用，而 README 里的 8787 只是示例。
set -e
PORT="${1:-8888}"
STATE="${2:-${SUPERAGENT_STATE_DIR:-$PWD/.superagent}}"
cd "$(dirname "$0")/.."

if [ ! -f dist/web/index.html ]; then
  echo "面板还没构建，先跑 npm run web:build"
  npm run web:build
fi

echo "superagent · state $STATE · port $PORT"
SUPERAGENT_STATE_DIR="$STATE" PORT="$PORT" exec node src/app/server.ts
