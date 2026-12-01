#!/bin/sh
# 以项目内的 PM2 和 Node.js 20 运行开发进程，不依赖调用者的 PATH。
# 使用默认 PM2_HOME（~/.pm2），与其他 pm2 命令共享同一守护进程。
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cli="$root/node_modules/pm2/bin/pm2"

if [ ! -f "$cli" ]; then
  echo "未找到 $cli，请先在工程根目录执行 npm ci" >&2
  exit 1
fi

node_bin=""
for candidate in "$HOME"/.nvm/versions/node/v2*/bin/node "$HOME"/.nvm/versions/node/v18*/bin/node; do
  if [ -x "$candidate" ]; then
    node_bin="$candidate"
    break
  fi
done

if [ -z "$node_bin" ] && command -v node >/dev/null 2>&1; then
  node_bin=$(command -v node)
fi

if [ -z "$node_bin" ]; then
  echo "未找到 Node.js。请安装 Node.js 20 或通过 nvm 安装后重试。" >&2
  exit 1
fi

major=$("$node_bin" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$major" -lt 18 ]; then
  echo "PM2 需要 Node.js 18 或更高版本，当前 $node_bin 为 $( "$node_bin" -v )。" >&2
  echo "请安装 Node.js 20，或把可用版本加入 PATH 后重试。" >&2
  exit 1
fi


exec "$node_bin" "$cli" "$@"
