# 智能体工作台

面向 Ubuntu 服务端和内网 Windows 7 / Chrome 109.0.5415.120 客户端。前端 Vue 3、TypeScript、Vite、Tailwind CSS 3.4、shadcn-vue，后端 FastAPI。模块范围见 docs/functional-scope.txt，设计边界见 docs/architecture.md。接口文档为同源 /api/v1/openapi.json，不依赖 CDN。

## 开发态

在工程目录使用 Node 20、Python 3.11 或 3.12、uv 0.8.22。首次准备依赖需访问软件仓库或内网镜像。开发运行时使用已安装的依赖。

```sh
(cd backend && uv sync --frozen)
npm ci
(cd frontend && corepack pnpm install --frozen-lockfile)
npm start
npm run status
```

开发态从宿主机工程根目录运行，Vite 监听 5173 并将 /api 转发到回环地址的 8000 端口。通过 npm run status 查看 PM2 进程，npm stop 停止本项目进程。修改环境变量后执行 node_modules/.bin/pm2 restart ecosystem.config.cjs --update-env。当前主机环境的配置见 docs/ops.md。

## Compose 部署

在宿主机工程目录按需复制 .env.example 为 .env。使用 docker compose up -d --build --wait 启动。仅前端发布端口（默认 8180）。运行期无需下载字体、脚本或依赖。离线安装可在可构建环境打包并在目标 Ubuntu 上载入。配合 compose.yaml 使用下列命令。

```sh
docker image save agent-dev-api:0.1.0 agent-dev-web:0.1.2 -o agent-dev-images.tar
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

界面架构、工作区分组、alova 全局状态、Handsontable 表格、文件预览及验收流程见 [UI 开发标准](docs/ui-standard.md)。前端在 frontend/ 使用 pnpm 10.28.2；根目录的 npm 脚本用于 PM2。

## 前端组件

前端使用 Tailwind CSS 3.4.17 和本地维护的 shadcn-vue 组件。样式由 PostCSS 在构建阶段生成。主题颜色在 frontend/tailwind.config.cjs 中设置，布局使用 Tailwind 工具类。基础组件位于 frontend/src/components/ui，来自 shadcn-vue v1.0.3 的 New York 注册表（MIT 许可证随源码提供）。页面通过 @/components/ui 导入组件，业务组合组件放在 frontend/src/components。浏览器目标为 Chrome 109，客户端运行不访问组件注册表或 CDN。
