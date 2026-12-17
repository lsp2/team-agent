# Team Agent 离线部署

适用 Linux x86_64，要求已安装 Docker Engine 和 Docker Compose v2。交付目录中的镜像归档包含 Nginx Web、API 和 Worker 共用镜像、PostgreSQL 16、MinIO。

## 1. 配置

在首次部署的 Ubuntu 主机上，复制整个 deploy 目录，包含隐藏文件和 images。进入 deploy 后准备环境文件。

    test -f .env || cp .env.example .env
    chmod 600 .env

编辑 .env。已有随包生成的 .env 时可直接修改其中的初始账号、密码和监听地址。使用模板时，填写留空的密码和平台密钥。模型等可选项可留空。

| 配置项 | 用途 |
| --- | --- |
| IMAGE_TAG | 必须与 images 归档中的镜像标签一致 |
| WEB_BIND、WEB_PORT | Nginx 宿主机监听地址和端口，默认对内网开放 8180。仅供本机上级代理访问时设为 127.0.0.1 |
| TENANT_ID、INITIAL_ADMIN_USERNAME、INITIAL_ADMIN_PASSWORD | 首次创建租户及管理员的登录信息，初始密码至少 8 个字符 |
| DEFAULT_USER_PASSWORD | 用户管理中新建用户的初始密码，至少 8 个字符 |
| POSTGRES_DB、POSTGRES_USER、POSTGRES_PASSWORD | PostgreSQL 库名、用户名和密码 |
| S3_ACCESS_KEY、S3_SECRET_KEY、S3_BUCKET | MinIO 账号、密钥和存储桶，密钥至少 8 个字符 |
| CHAT_WORKER_REPLICAS、CHAT_WORKER_SLOTS | Worker 容器数和每个容器的对话执行槽位，默认 1 × 4。调整后重新执行 Compose 启动命令 |
| AGENT_SECRET_KEY | 平台密钥，可用 openssl rand -hex 32 生成，升级时保留原值 |

有美元符号、井号或空格的 .env 值请用单引号包裹。数据库、MinIO、API、Worker 均仅通过 Compose 网络访问。Nginx 配置位于 nginx.conf，可按内网入口需求调整，修改后执行 docker compose restart web。

外部技能中心和 SKILL.md URL 导入默认关闭。如需启用，在 .env 中按需添加 SKILLS_HUB_URL 或 SKILLS_URL_ALLOWLIST，参见[技能来源配置](../docs/skills-hub.md)。内置与平台上传的扩展无需设置 LOCAL_MCP_CONNECTORS。如需接入运维管理的内网 MCP 服务，参见[连接器配置](../docs/connectors.md)。

如需分发 Windows 本地文件连接器，构建 API 镜像前先准备客户端安装包。参见[本地文件连接器](../docs/local-file-connector.md)。

## 2. 导入并启动

在目标主机进入复制过来的 deploy 目录，执行：

    bash start.sh

脚本按 .env 的 IMAGE_TAG 校验 SHA-256、导入镜像、检查架构并启动 Compose，等待服务健康。目标机只需要 Linux AMD64、Docker Engine 和 Compose v2，启动过程使用随包镜像。

打开 http://部署主机IP:8180，填写 .env 中的租户、初始管理员名和密码。也可用 curl 检查 /api/v1/health 和 /api/v1/storage/status。后者的 database 和 object_store 应均为 true。

## 3. 维护

- 查看近期日志：docker compose logs --tail 80 web api chat-worker postgres minio
- 停止并保留数据：docker compose down
- 升级前备份 PostgreSQL、MinIO 和 .env，保留 Compose 项目名 team-agent。替换镜像与配置文件后沿用原 .env，再更新 IMAGE_TAG，执行 bash start.sh。
- PostgreSQL 账号参数和平台初始账号只在相应数据首次初始化时生效。已有的数据库凭据应在 PostgreSQL 内更改，已有的管理员密码在平台内修改。
- 模型供应商可在平台配置中设置。容器访问内网服务请使用对应的内网 IP 或域名。

## 4. 在开发机打包新镜像

在开发机的 `deploy/.env` 中把 `IMAGE_TAG` 改为新的标签，例如 `2026.12.18-amd64`，然后运行：

    cd /home/ubuntu/team-agent
    bash scripts/package-deploy.sh

脚本构建 Linux AMD64 的 Web 和 API/Worker 镜像，与本机已有的 PostgreSQL、MinIO 镜像一起写入 `deploy/images/team-agent-images-<IMAGE_TAG>.tar.gz`，并生成 `SHA256SUMS`。详见[打包与验收](../docs/ops.md#打包新镜像与-docker-部署验收)。
