# Team Agent 离线部署

适用 Linux x86_64，要求已安装 Docker Engine 和 Docker Compose v2。交付目录中的镜像归档包含 Nginx Web、API 和 Worker 共用镜像、PostgreSQL 16、MinIO。

## 1. 配置

在首次部署的 Ubuntu 主机上，复制整个 deploy 目录，包含隐藏文件和 images。进入 deploy 后准备环境文件。

    test -f .env || cp .env.example .env
    chmod 600 .env

编辑 .env。已有随包生成的 .env 时可直接修改其中的初始账号、密码和监听地址。使用模板时，填写留空的密码和平台密钥。模型等可选项可留空。

| 配置项 | 用途 |
| --- | --- |
| APP_NAME | 应用显示名称，修改后运行 bash start.sh 生效，更新登录页、侧栏和浏览器标题 |
| INITIAL_DEPARTMENT_NAME、INITIAL_DEPARTMENT_CODE | 初始根部门名称和编号，默认总部、default，仅初始化或旧库缺少根部门时生效 |
| SKILL_SANDBOX_SLOTS | 技能脚本沙箱的全局并发上限，默认 4 |
| IMAGE_TAG | 四种镜像的默认标签，与已部署镜像一致 |
| API_IMAGE_TAG、WEB_IMAGE_TAG、POSTGRES_IMAGE_TAG、MINIO_IMAGE_TAG | 对应镜像的独立标签，留空使用 IMAGE_TAG |
| WEB_BIND、WEB_PORT | Nginx 宿主机监听地址和端口，默认对内网开放 8180。仅供本机上级代理访问时设为 127.0.0.1 |
| TENANT_ID、INITIAL_ADMIN_USERNAME、INITIAL_ADMIN_PASSWORD | 首次创建租户及管理员的登录信息，初始密码至少 8 个字符 |
| DEFAULT_USER_PASSWORD | 用户管理中新建用户的初始密码，至少 8 个字符 |
| POSTGRES_DB、POSTGRES_USER、POSTGRES_PASSWORD | PostgreSQL 库名、用户名和密码 |
| S3_ACCESS_KEY、S3_SECRET_KEY、S3_BUCKET | MinIO 账号、密钥和存储桶，密钥至少 8 个字符 |
| CHAT_WORKER_REPLICAS、CHAT_WORKER_SLOTS | Worker 容器数和每个容器的共享执行槽位，默认 1 × 4。调整后重新执行 Compose 启动命令 |
| AGENT_SECRET_KEY | 平台密钥，可用 openssl rand -hex 32 生成，升级时保留原值 |

有美元符号、井号或空格的 .env 值请用单引号包裹。数据库、MinIO、API、Worker 均仅通过 Compose 网络访问。Nginx 配置位于 nginx.conf，可按内网入口需求调整，修改后执行 docker compose restart web。

外部技能中心和 SKILL.md URL 导入默认关闭。如需启用，在 .env 中按需添加 SKILLS_HUB_URL 或 SKILLS_URL_ALLOWLIST，参见[技能来源配置](../docs/skills-hub.md)。内置与平台上传的扩展无需设置 LOCAL_MCP_CONNECTORS。如需接入运维管理的内网 MCP 服务，参见[连接器配置](../docs/connectors.md)。

如需分发 Windows 本地文件连接器，构建 API 镜像前先准备客户端安装包。参见[本地文件连接器](../docs/local-file-connector.md)。

## 2. 导入并启动

在目标主机进入复制过来的 deploy 目录，执行：

    bash start.sh

脚本按 .env 中各镜像的实际标签校验 SHA-256、导入单独的镜像包，兼容已有整包和本机已安装的镜像，并检查架构及启动 Compose，等待服务健康。目标机只需要 Linux AMD64、Docker Engine 和 Compose v2，启动过程使用随包镜像。

打开 http://部署主机IP:8180，填写 .env 中的租户、初始管理员名和密码。也可用 curl 检查 /api/v1/health 和 /api/v1/storage/status。后者的 database 和 object_store 应均为 true。

## 3. 维护

- 查看近期日志：docker compose logs --tail 80 web api chat-worker postgres minio
- 停止并保留数据：docker compose down
- 升级前备份 PostgreSQL、MinIO 和 .env，保留 Compose 项目名 team-agent。同步有变化的部署文件，沿用原 .env，仅更新本次升级的镜像标签，执行 bash start.sh。
- PostgreSQL 账号参数和平台初始账号只在相应数据首次初始化时生效。已有的数据库凭据应在 PostgreSQL 内更改，已有的管理员密码在平台内修改。
- 模型供应商可在平台配置中设置。容器访问内网服务请使用对应的内网 IP 或域名。

## 4. 在开发机打包新镜像

进入项目根目录，按需指定打包范围：

    bash scripts/package-deploy.sh app       # API 与 Web
    bash scripts/package-deploy.sh api       # 仅 API（含共享 Worker 和技能沙箱服务）
    bash scripts/package-deploy.sh web       # 仅 Web
    bash scripts/package-deploy.sh postgres  # 仅 PostgreSQL
    bash scripts/package-deploy.sh minio     # 仅 MinIO
    bash scripts/package-deploy.sh all       # 首次部署的全部四个镜像

每个镜像独立生成 `deploy/images/team-agent-<组件>-<标签>.tar.gz` 和对应的 `.tar.gz.sha256` 校验文件。打包脚本默认 AMD64。

### 升级到统一调度

本版沿用现有服务与数据卷。四类任务共用 `chat-worker`。API 和 Worker 启动时自动创建 `runtime_permits`，无需手动改表。不要让新旧调度器混跑。

1. 在开发机 `deploy/.env` 设置新的 `API_IMAGE_TAG`，从项目根目录执行 `bash scripts/package-deploy.sh api`。准备 API 归档、对应的 `.sha256` 和本版 `deploy/compose.yaml`。
2. 在目标机原部署目录等待在途任务和个人问卷结束，备份原配置和数据。执行 `docker compose stop chat-worker api`。
3. 将归档与校验文件放到 `images/`，同步 `compose.yaml`。保留目标机 `.env`，只更新 `API_IMAGE_TAG`。无须改动已有的 Web、PostgreSQL、MinIO 标签或清理卷。
4. 执行 `bash start.sh`，再用 `docker compose ps` 检查 API、Worker、技能沙箱服务和 Web。回退时先停止 API 与 Worker，再恢复旧标签和旧 Compose 文件并执行同一启动命令。

旧 `.env` 可直接使用。默认单账号 8、单群 4、模型请求总计 32、同一模型服务 16、Agent Office 4、每进程挂起问卷 16。按需从 `.env.example` 复制 `RUNTIME_` 配置。四类工作合计的执行名额仍受 `CHAT_WORKER_REPLICAS × CHAT_WORKER_SLOTS` 限制。

### 仅更新前后端

在开发机 `deploy/.env` 增加或修改以下两项，原 IMAGE_TAG 保留为当前数据库与 MinIO 使用的标签。每次发布使用新标签，例如：

    API_IMAGE_TAG=2026.12.20-amd64
    WEB_IMAGE_TAG=2026.12.20-amd64

运行 `bash scripts/package-deploy.sh app`，将生成的 API、Web 归档和两个校验文件复制到目标机的 deploy/images。如果目标机之前使用整包方式，需要同时同步新版 compose.yaml 和 start.sh（保留目标机原有 .env）；之后只在目标机 .env 添加或更新这两项标签，再执行 `bash start.sh`。已有 PostgreSQL 与 MinIO 镜像和数据卷继续使用原标签。必要的数据库迁移由新版后端启动时执行。

首次部署时运行 `bash scripts/package-deploy.sh all`，复制完整 deploy 目录并配置 .env 后运行 `bash start.sh`。
