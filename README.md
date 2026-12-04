# 智能体工作台

面向 Ubuntu 服务端和内网 Windows 7 / Chrome 109.0.5415.120 客户端。前端 React 19、TypeScript、Vite、Tailwind CSS 3.4、shadcn/ui（基于 shadcn-admin 改造），后端 FastAPI。模块范围见 docs/functional-scope.txt，设计边界见 docs/architecture.md。接口文档为同源 /api/v1/openapi.json，不依赖 CDN。

## 开发态

在工程目录使用 Node 20、Python 3.11 或 3.12、uv 0.8.22。首次准备依赖需访问软件仓库或内网镜像。开发运行时使用已安装的依赖。

```sh
(cd backend && uv sync --frozen)
pnpm install
(cd frontend && pnpm install --frozen-lockfile)
pnpm start
pnpm run status
```

开发态从宿主机工程根目录运行，进程统一由 PM2 管理：pnpm start 启动、pnpm run status 查看、pnpm run logs 查看日志、pnpm run restart 应用环境变量变更、pnpm stop 停止。scripts/pm2.sh 自行解析 Node 20 与 uv 的绝对路径，使用默认 PM2 主目录 ~/.pm2，因此 pm2 list 与工程脚本看到同一组进程。服务器默认 PATH 不含 Node 20 与 pnpm，首次使用需执行一次 source ~/.profile 加载 ~/.local/bin 下的 pm2 与 pnpm 入口。Vite 监听 5173 并将 /api 转发到回环地址的 8000 端口。当前主机环境的配置见 docs/ops.md。

浏览器扩展的安装、网页授权和发布流程见[浏览器扩展说明](docs/browser-extension.md)。

开发环境只使用 PM2，不重建镜像：除明确要求外，不执行 docker compose build、up 或 restart，也不重启已运行的容器。容器仅用于内网交付验收。

自定义模型供应商的出站白名单、内网地址示例和配置生效步骤见[模型供应商部署说明](docs/ops.md#模型供应商出站白名单)。

## Compose 部署

在宿主机工程目录按需复制 .env.example 为 .env。使用 docker compose up -d --build --wait 启动。仅前端发布端口（默认 8180）。运行期无需下载字体、脚本或依赖。离线安装可在可构建环境打包并在目标 Ubuntu 上载入。配合 compose.yaml 使用下列命令。

```sh
docker image save agent-dev-api:0.1.0 agent-dev-web:0.1.3 -o agent-dev-images.tar
docker image load -i agent-dev-images.tar
docker compose up -d --no-build --pull never --wait
```

## 集成配置

MODEL_BASE_URL 为包含版本前缀的模型服务地址，KB_BASE_URL 为知识库协议基址。两者均由管理员设置；相应上游密钥为 MODEL_API_KEY 和 KB_API_KEY。受信客户端调用模型或知识库 API 时传入 Authorization: Bearer <INTEGRATION_TOKEN>。此令牌独立于上游密钥；无令牌时集成调用关闭。浏览器目录与配置状态接口仅返回公开的框架元数据，不返回密钥或上游地址。TENANT_ID 和 SERVICE_ACTOR 指定此部署的受信调用身份。首期不提供多租户登录。

模型适配器提供同步、非流式文本对话和向量接口。知识库适配器提供健康检查、列库、列文档、上传文本文档、删除及全局/库内检索。检索请求的 base_ids 为空表示全局。知识库上游采用项目定义的协议，路径及响应见 backend/tests/test_contracts.py。后续供应商按该契约对接，二进制文档解析、授权、图谱和投递作为后续业务模块。

## 扩展与验证

backend/app/catalog.json 保存中文模块名称、分组、入口 ID 和本期状态。后端业务可新增独立 APIRouter，在 create_app 中注册；前端通过稳定 ID 绑定业务页面。业务模块提供任务对应的页面骨架、字段和空状态。桌面与浏览器插件状态来自 /api/v1/connectors/local。真实服务不参与框架测试。

```sh
(cd backend && uv run --frozen pytest -q)
(cd frontend && corepack pnpm run build)
docker compose config --quiet
```

## 前端开发标准

界面架构、工作区分组、文件预览及验收流程见 [UI 开发标准](docs/ui-standard.md)。前端在 frontend/ 使用 pnpm 10.28.2；根目录的 npm 脚本用于 PM2。

## 前端组件

前端使用 Tailwind CSS 3.4.17 和本地维护的 shadcn/ui 组件。样式由 PostCSS 在构建阶段生成。主题颜色在 frontend/tailwind.config.cjs 中设置，布局使用 Tailwind 工具类。基础组件位于 frontend/src/components/ui；应用外壳及组件改编自 satnaing/shadcn-admin，适用的 MIT 许可见 frontend/public/licenses/shadcn-admin.txt；Handsontable 的 MIT 告示保留在 frontend/public/licenses/handsontable.txt。浏览器目标为 Chrome 109，客户端运行不访问组件注册表或 CDN。
