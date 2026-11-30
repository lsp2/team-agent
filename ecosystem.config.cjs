const path = require('node:path')
module.exports = {
  apps: [
    {
      name: 'agent-dev-api',
      cwd: path.join(__dirname, 'backend'),
      script: 'uv',
      args: 'run --frozen --offline uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload',
      interpreter: 'none'
    },
    {
      name: 'agent-dev-web',
      cwd: path.join(__dirname, 'frontend'),
      script: './node_modules/vite/bin/vite.js',
      args: '--host 127.0.0.1',
      interpreter: process.execPath
    }
  ]
}
