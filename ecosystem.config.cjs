const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const home = os.homedir()
const toolRoot = path.join(home, '.local', 'share', 'agent-dev-tools')

function firstExisting(candidates, label) {
  const found = candidates.find(candidate => candidate && fs.existsSync(candidate))
  if (!found) {
    console.error(`[agent-dev] 未找到${label}。安装后重试，或把实际路径加入 ecosystem.config.cjs 的候选列表。`)
  }
  return found
}

function nvmNodes() {
  const versions = path.join(home, '.nvm', 'versions', 'node')
  try {
    return fs.readdirSync(versions)
      .filter(name => /^v(18|20|22|24)\./.test(name))
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
      .map(name => path.join(versions, name, 'bin', 'node'))
      .filter(candidate => fs.existsSync(candidate))
  } catch {
    return []
  }
}

// 开发态复用 .env：数据库与对象存储指向 compose 暴露的本机端口。
function loadEnv() {
  const file = path.join(__dirname, '.env')
  if (!fs.existsSync(file)) {
    console.warn('[agent-dev] 未找到 .env，开发态使用默认配置')
    return {}
  }
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2]
  }
  return values
}

const env = loadEnv()
env.RUNTIME_USER_SLOTS ||= '8'
env.RUNTIME_GROUP_SLOTS ||= '4'
env.RUNTIME_MODEL_SLOTS ||= '32'
env.RUNTIME_PROVIDER_SLOTS ||= '16'
env.RUNTIME_OFFICE_SLOTS ||= '4'
env.RUNTIME_WAITING_LIMIT ||= '16'
const sandboxUrl = env.SKILL_SANDBOX_URL || "http://127.0.0.1:8010"
const workerEnv = {
  ...env,
  SKILL_SANDBOX_URL: sandboxUrl,
  CHAT_PROCESS_ROLE: 'worker',
  CHAT_WORKER_REPLICAS: env.CHAT_WORKER_REPLICAS || '1',
  CHAT_WORKER_SLOTS: env.CHAT_WORKER_SLOTS || '4',
}

const node = firstExisting([...nvmNodes(), process.execPath], ' Node.js 18 或更高版本') || process.execPath
const uv = firstExisting([
  path.join(toolRoot, 'bin', 'uv'),
  path.join(home, '.local', 'bin', 'uv'),
  '/usr/local/bin/uv',
  '/usr/bin/uv',
], ' uv')

module.exports = {
  apps: [
    {
      name: 'agent-dev-api',
      cwd: path.join(__dirname, 'backend'),
      script: uv || 'uv',
      args: 'run --frozen --offline uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload --timeout-graceful-shutdown 5',
      interpreter: 'none',
      env: { UV_PYTHON_INSTALL_DIR: path.join(toolRoot, 'python'), ...env, SKILL_SANDBOX_URL: sandboxUrl, CHAT_PROCESS_ROLE: 'api' },
    },
    {
      name: 'agent-dev-chat-worker',
      cwd: path.join(__dirname, 'backend'),
      script: uv || 'uv',
      args: 'run --frozen --offline python -m app.dev_worker',
      interpreter: 'none',
      kill_timeout: 5000,
      env: { UV_PYTHON_INSTALL_DIR: path.join(toolRoot, 'python'), ...workerEnv },
    },
    {
      name: 'agent-dev-skill-sandbox',
      cwd: path.join(__dirname, 'backend'),
      script: uv || 'uv',
      args: 'run --frozen --offline uvicorn app.skill_sandbox:app --host 127.0.0.1 --port 8010',
      interpreter: 'none',
      env: { UV_PYTHON_INSTALL_DIR: path.join(toolRoot, 'python'), AGENT_SECRET_KEY: env.AGENT_SECRET_KEY || '', SKILL_SANDBOX_SLOTS: env.SKILL_SANDBOX_SLOTS || '4', SKILL_SANDBOX_IMAGE: env.SKILL_SANDBOX_IMAGE || 'python:3.11-slim-bookworm' },
    },
    {
      name: 'agent-dev-web',
      cwd: path.join(__dirname, 'frontend'),
      script: './node_modules/vite/bin/vite.js',
      args: '--host 0.0.0.0',
      interpreter: node,
    },
  ],
}
