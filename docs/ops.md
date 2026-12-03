# 宿主机开发与内网部署

工程的目标路径是 192.168.200.181 上的 /srv/agent-dev，由管理员将该目录挂载到 /dev/vdb。用 findmnt -T /srv/agent-dev 和 test -w /srv/agent-dev 核对设备与写权限。源码、Git 历史和离线交付包均应放在这个普通宿主机目录下。

当前已在宿主机目录运行。管理员可通过 findmnt --fstab --mountpoint /srv/agent-dev 或对应 systemd mount 单元检查开机挂载配置。

## 开发态

在工程根目录用 npm 脚本经 PM2 启动，不需要预先导出 PATH 或 PM2_HOME。scripts/pm2.sh 从 nvm 目录选取 Node 18 以上的版本，缺失时报错退出；ecosystem.config.cjs 解析 uv 与 Node 的绝对路径，未找到时打印提示。PM2 主目录为工程内的 .pm2，已在 .gitignore 中忽略。首次安装依赖后，依赖锁定文件应保留在 Git 中。

```sh
cd /srv/agent-dev
(cd backend && $HOME/.local/share/agent-dev-tools/bin/uv sync --frozen --python 3.11)
pnpm install
(cd frontend && pnpm install --frozen-lockfile)
pnpm start
pnpm run status
```

开发环境只使用 PM2。除明确要求外，不执行 docker compose build、up 或 restart，也不重启已运行的容器；容器仅用于内网交付验收。

## Compose 部署

在工程根目录运行 WEB_BIND=192.168.200.181 docker compose up -d --build --wait。入口为 http://192.168.200.181:8180 。服务健康检查为 /api/v1/health，接口描述为 /api/v1/openapi.json。模型与知识库在管理员设置上游地址和凭证后才可调用。

## 离线包

将 release 目录复制到目标 Ubuntu 后，在其中运行以下命令。可在 .env 中设置 WEB_BIND、WEB_PORT 和服务配置。

```sh
sha256sum -c SHA256SUMS
docker image load -i agent-dev-images.tar.gz
docker compose up -d --no-build --pull never --wait
```

## 持久化服务

Compose 提供 postgres 与 minio 两个服务，仅绑定回环地址，供容器与宿主机开发态共用：

| 服务 | 容器内地址 | 宿主机地址 |
| --- | --- | --- |
| PostgreSQL | postgres:5432 | 127.0.0.1:55432 |
| MinIO S3 | minio:9000 | 127.0.0.1:9000 |
| MinIO 控制台 | minio:9001 | 127.0.0.1:9001 |

MinIO 官方 Docker 镜像已从 Docker Hub 下线，官方改为从源码构建。本仓库在 docker/minio 内用 go install github.com/minio/minio@latest 得到的二进制打包为 agent-dev-minio:local，Dockerfile 与二进制分离，升级时重新生成二进制即可。

开发态由 ecosystem.config.cjs 读取工程根目录 .env，DATABASE_URL 与 S3_ENDPOINT 指向上述宿主机端口，因此 pm2 启动的接口与容器共用同一套数据库和对象存储。

## 身份初始化与加密

开发环境的 .env 由 PM2 读取，保持文件权限为 0600。AGENT_SECRET_KEY 由运维生成一次并在各 API 进程使用相同值，随其他环境密钥一起备份。可在新主机的终端中运行以下命令，把生成值直接写入 .env。已有值时继续使用该值，已保存的智能体 API Key 需要原值解密。

```sh
cd /srv/agent-dev
chmod 600 .env
if ! grep -Eq '^AGENT_SECRET_KEY=.+$' .env; then
  sed -i '/^AGENT_SECRET_KEY=$/d' .env
  python3 -c 'import secrets; print("\nAGENT_SECRET_KEY=" + secrets.token_urlsafe(48))' >> .env
fi
```

首次使用时可按 [身份初始化说明](../backend/app/identity/README.md) 通过部署配置自动创建租户和初始管理员，也可在受控终端手动初始化。登录后可从知识库的文档页发起分片上传，单文件上限为 512 MiB。内网入口经代理时保留原请求的 Host 与端口，单个分片的请求体上限为 5 MiB。新的文本文档元数据与对象路径均按租户区分。旧文档仅对 TENANT_ID 对应租户内持有 documents.legacy 权限的用户可见。

更改 .env 后需要让对应 API 进程重新读取环境变量。开发环境可执行 `sh scripts/pm2.sh restart ecosystem.config.cjs --only agent-dev-api --update-env` 前先确认进程的定义，或从工程根目录使用 `npm run restart` 重新加载 ecosystem.config.cjs。

## 自定义模型供应商

1. 在「平台配置 → 模型管理」填写供应商的 HTTP 或 HTTPS API 基础地址，例如 `http://models.intra:8000/v1`，并保存对应的 API Key。API 进程必须能解析并访问该地址。
2. 在供应商详情测试连接、发现或同步模型。填写模型时使用供应商返回的模型 ID，并可点击「测试连通性」发起模型请求。平台自动拼接具体接口路径，模型请求不会跟随重定向。
3. 为供应商设置默认 LLM，并在智能体配置中选择该供应商。供应商与 API Key 按租户管理。
