#!/bin/sh
set -eu

cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [ ! -r .env ]; then
  printf '%s\n' '请先复制 .env.example 为 .env，并填写本机开发配置。' >&2
  exit 1
fi

if [ ! -f node_modules/pm2/bin/pm2 ] || [ ! -f frontend/node_modules/vite/bin/vite.js ] || [ ! -x backend/.venv/bin/python ]; then
  printf '%s\n' '开发依赖尚未安装。请按 README 的首次配置步骤安装后再启动。' >&2
  exit 1
fi

# Build the extension configuration page into the files served by the API.
for node_dir in "$HOME"/.nvm/versions/node/v2*/bin; do
  if [ -x "$node_dir/node" ]; then
    PATH="$node_dir:$PATH"
    export PATH
    break
  fi
done
(cd frontend && node node_modules/vite/bin/vite.js build --config extension.vite.config.ts)

docker compose up -d --wait --wait-timeout 90 postgres minio
# Keep API and Workers on the same shared resource limits.
sh scripts/pm2.sh jlist | node -e '
const fs = require("node:fs")
const apps = require("./ecosystem.config.cjs").apps
const running = JSON.parse(fs.readFileSync(0, "utf8"))
for (const name of ["agent-dev-api", "agent-dev-chat-worker"]) {
  const desired = apps.find(app => app.name === name)
  const existing = running.find(app => app.name === name)?.pm2_env
  if (!existing) continue
  const currentArgs = [].concat(existing.args || []).join(" ")
  const keys = Object.keys(desired.env).filter(key => key.startsWith("RUNTIME_"))
  if (name === "agent-dev-chat-worker") keys.push("CHAT_WORKER_REPLICAS", "CHAT_WORKER_SLOTS", "SKILL_SANDBOX_URL")
  if (currentArgs !== desired.args || keys.some(key => existing.env?.[key] !== desired.env[key])) {
    require("node:child_process").execFileSync("sh", ["scripts/pm2.sh", "delete", name], { stdio: ["ignore", "inherit", "inherit"] })
  }
}
'

for app in agent-dev-skill-sandbox agent-dev-api agent-dev-chat-worker agent-dev-web; do
  pid=$(sh scripts/pm2.sh pid "$app")
  if [ "$pid" = 0 ] || ! kill -0 "$pid" 2>/dev/null; then
    sh scripts/pm2.sh start ecosystem.config.cjs --only "$app"
  fi
done

deadline=$(($(date +%s) + 60))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if curl --noproxy "*" -fs --max-time 2 http://127.0.0.1:8010/health >/dev/null &&
     worker_status=$(curl --noproxy '*' -fs --max-time 2 http://127.0.0.1:8001/api/v1/storage/status) &&
     printf '%s' "$worker_status" | python3 -c 'import json, sys; status = json.load(sys.stdin); sys.exit(not (status.get("database") and status.get("object_store")))' 2>/dev/null &&
     status=$(curl --noproxy '*' -fs --max-time 2 http://127.0.0.1:5173/api/v1/storage/status) &&
     printf '%s' "$status" | python3 -c 'import json, sys; status = json.load(sys.stdin); sys.exit(not (status.get("database") and status.get("object_store")))' 2>/dev/null; then
    printf '%s\n' '开发环境已启动，工作台端口为 5173。'
    exit 0
  fi
  sleep 1
done

printf '%s\n' '开发环境未在 60 秒内就绪。请检查 sh scripts/pm2.sh status 和 docker compose ps。' >&2
exit 1
