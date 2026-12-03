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


## 模型供应商出站白名单

平台配置中的供应商由租户管理员登记。接入新来源时，部署管理员还需在工程根目录的 `.env` 配置 `PLATFORM_PROVIDER_URL_ALLOWLIST`。白名单在 API 服务端生效，由该部署中的所有租户共享出站许可。每个租户仍使用自己登记的供应商和凭证。测试连接、发现或同步模型以及智能体对话都会检查该许可。变量默认留空，所有通过平台登记的供应商出站请求都会被拦截，页面会提示「该供应商来源未由部署配置明确允许」。

### 添加自定义供应商

1. 确认地址从 **API 进程所在的网络** 可达。Compose 部署时，以 API 容器能解析并连接的地址为准。
2. 将批准的来源加入 `.env`，多个来源用英文逗号分隔，并保留已有条目。白名单按协议、主机和端口精确匹配，默认端口分别是 HTTP 80 和 HTTPS 443。条目只填写来源，省略 API 路径、查询参数、用户名和密码。模型请求禁止跟随重定向。
3. 重载对应环境的 API 服务。在「平台配置 → 模型管理」填写供应商提供的 API 基础地址（例如以 /v1 结尾）并保存凭证。应用会自动拼接 /chat/completions 等接口路径，然后从页面测试连接。模型标识填写供应商模型列表返回的 ID，显示名称可自行填写。新增或编辑模型时，可在保存前点击「测试连通性」发送一条简短的模型请求。用于智能体对话时，为供应商选择默认 LLM，并在智能体配置中选择该供应商。

| 平台里的 API 基础地址 | 白名单条目 |
| --- | --- |
| `https://api.deepseek.com/v1` | `https://api.deepseek.com` |
| `http://models.intra:8000/v1` | `http://models.intra:8000` |

```dotenv
PLATFORM_PROVIDER_URL_ALLOWLIST=https://api.deepseek.com,http://models.intra:8000
```

同一来源新增模型、供应商记录或修改 API 路径时可复用原有条目。切换协议、主机或端口时，需要为新来源配置许可。白名单通过后如仍连接失败，检查 API 进程到供应商的 DNS、端口、TLS 和凭证。

### 应用配置变更

从工程根目录执行与部署方式对应的命令。

PM2 开发环境只需重载 API。

```sh
sh scripts/pm2.sh restart ecosystem.config.cjs --only agent-dev-api --update-env
```

Compose 部署需要重新创建 API 容器，才能读取更新后的环境变量。以下命令使用已部署的镜像。

```sh
docker compose up -d --no-deps --no-build --pull never --wait api
```
