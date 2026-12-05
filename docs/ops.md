# 宿主机开发与内网部署

| 环境 | 宿主机工程目录 | 开发入口 |
| --- | --- | --- |
| 当前开发主机 | `192.168.1.61:/home/ubuntu/team-agent` | [1.61:5173](http://192.168.1.61:5173/) |
| 原开发主机 | `192.168.200.181:/srv/agent-dev` | 旧工作目录及参考资料来源 |

源码、Git 历史、参考资料和离线交付包保存在宿主机。Docker 卷只保存 PostgreSQL 和 MinIO 服务数据。用 `findmnt -T /home/ubuntu/team-agent` 查看当前承载文件系统。原主机用 `findmnt -T /srv/agent-dev` 核对 /dev/vdb 的挂载，再用 `test -w /srv/agent-dev` 核对写权限。

## 参考资料

当前资料位于 `/home/ubuntu/team-agent/.reference/`。迁移或另建工作区时从现有宿主机复制这个目录，并核对文件校验和。Git 忽略该目录，运行和构建也不依赖它。

| 子目录 | 用途 |
| --- | --- |
| `ai-agent-handbook/` | 智能体工程手册 |
| `shadcn-admin/` | 平台界面骨架和管理台布局 |
| `shadcn-registry/` | select、dialog、scroll-area 等基础组件的注册表快照 |
| `chat-registry/` | 对话、问卷、输入框、附件和运行轨迹的组件与文档快照 |

## 开发态

在工程根目录通过 PM2 管理 Vite 和 Uvicorn。当前开发主机使用 Node 20.19.2、pnpm 10.28.2、Python 3.11。若非交互 shell 的 PATH 找不到 Node 或 pnpm，先用 nvm 加载 Node。PM2 CLI 来自根目录的依赖，脚本使用同一默认守护进程目录 `~/.pm2`。可用 `sh scripts/pm2.sh status` 检查。

```sh
cd /home/ubuntu/team-agent
npm ci
(cd backend && uv sync --frozen --python 3.11)
pnpm --dir frontend install --frozen-lockfile
./start-dev.sh
```

首次启动前按持久化服务说明准备 `.env`。之后直接执行 `./start-dev.sh`，统一启动 Compose 的 PostgreSQL 和 MinIO，以及 PM2 的 API 和 Vite。脚本会等待服务健康，已运行的 PM2 进程在重复启动时继续运行。API 监听回环地址的 8000，Vite 对内网开放 5173。排查时区分 `/api/v1/health` 的 API 进程状态和 `/api/v1/storage/status` 的数据库、对象存储状态。

## Compose 部署

从 `.env.example` 准备部署配置，并设置内网入口 `WEB_BIND`、`WEB_PORT`。构建环境先提供 `docker/minio/minio` 所需的 Linux 二进制，再执行 `docker compose up -d --build --wait`。默认 Web 端口为 8180，前端容器通过 Compose 网络访问 API。检查同源的 `/api/v1/health`、`/api/v1/storage/status` 和 `/api/v1/openapi.json`。

## 离线部署

在有镜像的构建环境把 `docker compose config --images` 列出的全部镜像打包，另行携带 `compose.yaml` 和目标环境配置模板。当前镜像包括 `agent-dev-api:0.1.0`、`agent-dev-web:0.2.0`、`postgres:16-alpine` 与 `agent-dev-minio:local`。目标机校验交付包后载入，不访问外部镜像仓库。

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

`docker/minio/Dockerfile` 使用构建上下文中的 `minio` 二进制生成 `agent-dev-minio:local`。裸 Git 工作区缺少二进制，可使用已有的交付镜像或在构建机提供匹配目标架构的二进制。

开发态由 `ecosystem.config.cjs` 读取根目录 `.env`，使用 `DATABASE_URL` 和 `S3_ENDPOINT` 连接宿主机端口。Compose 中的 API 使用容器服务名连接同一组服务，参数以 `compose.yaml` 为准。移机时分别备份 PostgreSQL、MinIO 数据和部署密钥。

## 身份初始化与加密

开发环境的 .env 由 PM2 读取，保持文件权限为 0600。AGENT_SECRET_KEY 由运维生成一次并在各 API 进程使用相同值，随其他环境密钥一起备份。可在新主机的终端中运行以下命令，把生成值直接写入 .env。已有值时继续使用该值，已保存的智能体 API Key 需要原值解密。

```sh
cd /home/ubuntu/team-agent
chmod 600 .env
if ! grep -Eq '^AGENT_SECRET_KEY=.+$' .env; then
  sed -i '/^AGENT_SECRET_KEY=$/d' .env
  python3 -c 'import secrets; print("\nAGENT_SECRET_KEY=" + secrets.token_urlsafe(48))' >> .env
fi
```

首次使用时可按 [身份初始化说明](../backend/app/identity/README.md) 通过部署配置自动创建租户和初始管理员，也可在受控终端手动初始化。登录后可从知识库的文档页发起分片上传，单文件上限为 512 MiB。内网入口经代理时保留原请求的 Host 与端口，单个分片的请求体上限为 5 MiB。新的文本文档元数据与对象路径均按租户区分。旧文档仅对 TENANT_ID 对应租户内持有 documents.legacy 权限的用户可见。

更改 .env 后需要让对应 API 进程重新读取环境变量。开发环境可执行 `sh scripts/pm2.sh restart ecosystem.config.cjs --only agent-dev-api --update-env` 前先确认进程的定义，或从工程根目录使用 `pnpm run restart` 重新加载 ecosystem.config.cjs。

## 自定义模型供应商

1. 在「平台配置 → 模型管理」填写供应商的 HTTP 或 HTTPS API 基础地址，例如 `http://models.intra:8000/v1`，并保存对应的 API Key。API 进程必须能解析并访问该地址。
2. 在供应商详情测试连接、发现或同步模型。填写模型时使用供应商返回的模型 ID，并可点击「测试连通性」发起模型请求。平台自动拼接具体接口路径，模型请求不会跟随重定向。
3. 为供应商设置默认 LLM，并在智能体配置中选择该供应商。供应商与 API Key 按租户管理。

平台模型管理已允许自定义 HTTP 和 HTTPS 供应商。需由 API 宿主机或容器访问该地址，容器内的 `localhost` 指向容器自身。知识库 BM25 和本地 OCR 无需配置 Embedding。
