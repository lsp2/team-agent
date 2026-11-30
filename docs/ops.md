# 宿主机开发与内网部署

工程的目标路径是 192.168.200.181 上的 /srv/agent-dev，由管理员将该目录挂载到 /dev/vdb。用 findmnt -T /srv/agent-dev 和 test -w /srv/agent-dev 核对设备与写权限。源码、Git 历史和离线交付包均应放在这个普通宿主机目录下。

当前已在宿主机目录运行。管理员可通过 findmnt --fstab --mountpoint /srv/agent-dev 或对应 systemd mount 单元检查开机挂载配置。

## 开发态

在 ubuntu 用户终端设置项目使用的解释器路径。PM2_HOME 独立于其他项目。首次安装依赖后，依赖锁定文件应保留在 Git 中。

```sh
cd /srv/agent-dev
export PATH="$HOME/.local/share/agent-dev-tools/bin:$HOME/.nvm/versions/node/v20.19.2/bin:$PATH"
export UV_PYTHON_INSTALL_DIR="$HOME/.local/share/agent-dev-tools/python"
export PM2_HOME="$HOME/.local/share/agent-dev-tools/pm2"
(cd backend && uv sync --frozen --python 3.11)
npm ci
(cd frontend && corepack pnpm install --frozen-lockfile)
npm start
npm run status
```

## Compose 部署

在工程根目录运行 WEB_BIND=192.168.200.181 docker compose up -d --build --wait。入口为 http://192.168.200.181:8180 。服务健康检查为 /api/v1/health，接口描述为 /api/v1/openapi.json。模型与知识库在管理员设置上游地址和凭证后才可调用。

## 离线包

将 release 目录复制到目标 Ubuntu 后，在其中运行以下命令。可在 .env 中设置 WEB_BIND、WEB_PORT 和服务配置。

```sh
sha256sum -c SHA256SUMS
docker image load -i agent-dev-images.tar.gz
docker compose up -d --no-build --pull never --wait
```
