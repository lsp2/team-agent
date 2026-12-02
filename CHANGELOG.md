# 更新日志

本项目所有值得记录的改动都写在此文件。格式参考 Keep a Changelog，版本号与前端镜像标签保持一致。

## [未发布]

### 变更
- 业务列表统一使用专家团的 shadcn Table 容器样式，圆角、边框、卡片底色与横向滚动由公共组件提供。
- 智能体能力配置中的技能、工具集和知识库统一使用 shadcn Card 间距，技能和知识库显示创建者页脚。
- 专家团编辑与成员选择改用右侧 Sheet；成员与模型供应商选择使用 shadcn Item，成员行显示描述、可见性、运行时与标签。
- 智能体能力配置的左侧类别留在滚动区外，只有右侧内容可滚动。仓库规范明确滚动区域采用最小包裹。
- 智能体能力配置改为左侧分类、右侧内容。智能体配置使用右侧 Sheet，只有页签内容滚动，外层页签与底部操作常驻；模型供应商增加明确的选中标记和只读说明。
- 智能体保存、编辑和从模板创建时同步技能库分组绑定；PostgreSQL 启动时补齐旧配置中已经选择的有效技能。
- 智能体模型配置以列表直接切换平台供应商，按稳定 ID 保存绑定，每行展示供应商当前默认 LLM；运行时解析入口每次读取平台当前默认值。对话内同供应商模型切换留待对话开发。
- 模型管理使用独立双栏布局：左侧供应商目录，右侧供应商配置和 LLM/Embedding 页签；新增、编辑与删除模型从所选供应商详情操作。
- 修复模型管理入口的 JSX 编译错误；模型供应商可配置带 API 路径的服务 URL，例如 /v1，出站仍按部署配置的来源检查。
- 按照官方 shadcn Select、Scroll Area 与 Dialog 注册表组件（适配项目 Radix 与 Tailwind 3 封装），将业务原生 select 改为 Select；长弹窗的滚动高度直接约束 Radix Viewport，短弹窗仍按内容收缩；选择弹层层级高于 Dialog。
- 统一删除确认到 shadcn Alert Dialog，智能体配置与全局搜索内容改用固定高度 Scroll Area；移除全局自定义滚动条样式。
- UI standard 明确新增弹窗、请求失败重试反馈及提交后的空状态规则。
- 统一长弹窗的 DialogHeader、字段滚动区与 DialogFooter；智能体、专家团、MCP、知识库和预览操作固定在弹窗底部，表单通过 useId 与 form 属性提交。

### 新增
- 用户目录和当前用户入口使用用户名文字头像；智能体、技能和知识库列表显示创建者用户名与头像。创建者从同租户既有记录解析。
- 平台配置新增租户级 SOUL、USER、MEMORY、AGENTS 上下文。左侧选类型，右侧使用剩余空间编辑并保存，更新受权限和版本保护。
- 接入租户隔离的平台模型供应商 CRUD、测试连接与模型发现/同步；提供左侧供应商清单、LLM/Embedding 表格、智能体引用与最近变更记录，API Key 仅写入加密存储并在响应中隐藏。发现/同步的出站请求要求 PLATFORM_PROVIDER_URL_ALLOWLIST 精确配置来源，默认关闭且逐请求禁止重定向。
- 加入同租户资料库与目录管理，支持私有、授权共享和租户可见范围；授权支持用户/智能体、读取/读写/管理权限及到期时间，按请求即时检查。
- 复用分片上传记录关联文档，提供目录筛选、限额预览、流式下载、知识服务适配器检索、服务状态接口及可注入的图谱/资料投递适配器。
- 接通知识库页面的资料库筛选、上传、预览、检索、授权与设置；图谱和连接器同步未接入时显示明确状态。
- 新增知识库隔离、授权过期、adapter 命中归属、受信 agent 搜索和同步投递回归用例；检索无获权库时不调用上游，全局回退扫描限为 100 份文档及 8 MiB 文本。

### 文档

- 在 .env.example 说明模型供应商发现来源 allowlist，Compose 将该配置传入 API 容器，空值保持默认关闭。

### 验证
- 本次提交验收：后端 pytest 62 项通过、8 项跳过；pnpm 前端生产构建通过（有大包体提示），Compose 配置与 5173 健康检查通过。
- 模型管理定向后端测试 18 项通过，前端 TypeScript 检查通过，5173 已加载最新模块。
- 后端全量 pytest：56 项通过、8 项跳过（1 条 Starlette 弃用警告）；前端 Node 20 / pnpm 构建通过（既有大 chunk 警告）。PM2 API/Web online，健康与 5173 HTTP 200；未联调真实知识库/连接器，未做浏览器页面测试。


### 开发规范

- 将 shadcn/ui 优先写入仓库规则，明确 Dialog、Alert Dialog、Scroll Area 和智能体交互的 AI Elements 组件选型。记录核心模块的串行实施计划。

### 新增
- 智能体与模板能力配置新增工具集、技能、MCP、知识库四个子标签；工具集使用统一目录和可勾选卡片，保留未知旧标识并允许显式移除。工具配置通过现有 capabilities.tools 字段持久化，不表示工具执行或连接状态。

### 验证
- 后端 pytest：49 项通过、8 项跳过（1 条 Starlette 弃用警告）；Node 20.19.2 / pnpm 10.28.2 前端构建通过（有既有大 chunk 警告）。PM2 API 与 Web 均 online，API health 和 5173 返回 HTTP 200；未启动页面测试。

### 新增
- 接入租户隔离的技能库 API 与页面：支持 SKILL.md URL、自部署 Skills Hub 和 ZIP 导入、私有/租户共享、来源与使用筛选，以及智能体技能绑定启停。
- 导入内容按 UTF-8 文本资料保存并按需查看，不解析或运行其中的指令；URL 来源默认关闭，需用 SKILLS_URL_ALLOWLIST 配置精确 origin，Skills Hub 需单独配置 SKILLS_HUB_URL。
- URL 与 Hub 请求使用固定目标、8 秒超时、字节上限且禁止重定向；Hub 请求不带平台凭证。ZIP 只读取唯一的 SKILL.md，拒绝路径穿越、符号链接、过量条目、过量展开字节及高压缩比。
- 增加技能库 API 模拟 HTTP 安全与租户隔离测试；取消共享时撤销其他成员智能体的绑定和技能引用。

### 文档
- 增加 Skills Hub 搜索/导入接口约定及部署配置说明。

### 验证
- 技能 API 模拟 HTTP 用例 11 项通过；全量后端测试 48 项通过、8 项跳过（1 条 Starlette 弃用警告）；前端 pnpm run build 通过（Vite 存在大 chunk 警告）。未做浏览器页面测试。
- PM2 API/Web 重启后保持 online；5173 返回 HTTP 200，API health 返回 ok，技能模块状态为“已接入”。

### 新增
- 接通专家团 API 与 #teams 页面：按租户和 agents.read/agents.write 权限读写，成员须为当前租户内已发布专家，提供字段校验、并发版本冲突保护、具名删除确认与 Sonner 反馈；被引用的智能体不能删除或取消发布。
- 建立租户身份基础：用户与角色目录、会话登录/退出和权限检查；会话凭证仅存摘要，角色权限变更和禁用用户的撤权对后续请求即时生效。
- 增加智能体与模板领域 API、配置编辑与目录；上传支持分片续传及单文件 512 MiB 上限。
- 增加表格目录页、浅色界面、Sonner 操作反馈、删除确认和用户/角色治理页面；登录代理需保留 Host/端口并正确传递可信 HTTPS 协议信息。

### 文档
- 更新身份代理与授权约定；保留 React UI 上游 shadcn-admin 及 Handsontable 的 MIT 许可和归属说明。
- backend/tests/drafts 保存尚未挂载的知识库及治理扩展测试意图（含服务账号、审批和审计）；知识库测试依赖尚不存在的 app.knowledge，治理测试依赖尚未挂载的治理端点。草稿不代表功能已接入或完成。

### 计划

- 记录两项后续工作：合并工作流与业务中心并采用 FlowGram.AI 编辑节点，使用 Open File Viewer 统一平台文件预览。详见 [开发计划](docs/implementation.md#后续开发计划)。

### 验证
- 专家团与智能体隔离 API 测试：8 项通过（1 条 Starlette 弃用警告）；前端 TypeScript 检查与 Vite production build 通过（含既有大 chunk 警告）。未执行页面浏览器验收；未重启 Compose。

## [0.2.0] - 2026-11-30

### 变更

- 前端由 Vue 3 迁移到 React 19，界面基于 satnaing/shadcn-admin 2.2.1 改造，保留其侧栏、Header、页面容器与组件体系。参考仓库留在 `.reference/shadcn-admin`，不参与构建。
- Tailwind 由 v4 降级到 3.4.17：`oklch()`、`color-mix()`、`w-(--var)`、`inset-s/e`、`*:` 等 v4 写法全部改为 v3 等价写法，主题色改为十六进制变量，保证 Chrome 109 正常渲染。
- 数据层使用 TanStack Query，与参考项目一致；模块目录、集成状态、连接器状态共用查询缓存。
- 保留 handsontable 6.2.2 作为数据表格，改用 React 生命周期直接实例化；文件预览改用 `@file-viewer/react` 3.3.7 与文本、图片 renderer。
- 23 个模块、5 个工作区的目录与页面全部迁入新工程，深链接仍为 `#<模块 ID>`。
- handsontable 与 file-viewer 改为按需加载，首屏主包由 1.83MB 降到约 428KB。
- 删除旧 Vue 前端；恢复 `frontend/Dockerfile`、`nginx.conf`、`.dockerignore`，镜像构建链路保持可用。

### 新增

- 后端接入 PostgreSQL（SQLAlchemy 2 + psycopg3）：模块目录落库并在启动时从 catalog.json 播种；数据库不可用时自动回退到 catalog.json，不阻塞服务。
- 接入 MinIO 对象存储保存文档正文，元数据写入 documents 表；新增存储状态与文档读写接口，未配置时统一返回 503。
- compose 增加 postgres 与 minio 服务及健康检查，api 等待两者就绪；web 镜像标签升至 0.2.0。
- MinIO 官方 Docker 镜像已从 Docker Hub 下线（官方改为源码构建），改为 `go install github.com/minio/minio@latest` 生成二进制并打包为本地镜像 `agent-dev-minio:local`，Dockerfile 放在 docker/minio。
- 持久化服务仅绑定回环：PostgreSQL `127.0.0.1:55432`、MinIO `127.0.0.1:9000/9001`；容器与 PM2 开发态共用同一套库与桶。
- 开发态由 ecosystem.config.cjs 读取工程根目录 .env，`pm2 restart ecosystem.config.cjs --update-env` 即可切换配置。
- 新增 Chromium 109 前端回归脚本，覆盖 23 条路由、侧栏布局、查询缓存复用、全局搜索、表格、文件预览与 1024/390 响应式。

### 验证

- 后端 pytest 16 项通过，含存储未配置时的降级用例。
- 前端 tsc 与 vite build 通过；Chromium 109 回归通过。

### 修复

- 开发进程统一用 PM2 启动。移除工程内 `PM2_HOME` 覆盖，改用默认 `~/.pm2`，使 `pm2 list` 与工程脚本看到同一守护进程。
- 服务器 PATH 未包含 Node 20 与 pnpm，导致 `pm2`、`pnpm` 命令不可用。新增 `~/.local/bin/pm2` 与 `~/.local/bin/pnpm` 入口脚本，固定使用 Node 20；重新登录或 `source ~/.profile` 后生效。
- 根 `package.json` 增加 `packageManager: pnpm@10.28.2`，避免 corepack 解析到参考仓库声明的版本。

### 文档

- README 与 docs/ops.md 的开发态命令改为 pnpm，并补充全局命令的 PATH 说明。

## [0.1.3] - 2026-11-30

### 变更

- 页面外壳统一为顶部 Header、左侧菜单、右侧内容三区，概览页与业务页使用同一外壳，菜单与内容各自独立滚动。
- 768px 以下收起左栏，Header 菜单按钮打开左侧 Sheet；全局搜索改用 Dialog，支持 Ctrl+K 打开、Escape 关闭。
- 页内分页改用 shadcn Tabs，不再自建 tab 语义与选中样式。
- 删除 `.workspace-page`、`.workspace-row`、`.field`、`.canvas-grid` 等自定义组件类，改用 Tailwind 工具类与组件变体。
- 新增 tailwindcss-animate，Sheet 与 Dialog 的进入、退出动效直接使用组件自带动画类。
- 全局滚动条收窄至 8px，Chrome 109 走 `::-webkit-scrollbar`，其余浏览器走 `scrollbar-width: thin`。

### 修复

- 开发进程改用 PM2 标准启动方式：`scripts/pm2.sh` 自行解析 Node 18 以上版本与 uv 的绝对路径。
- 修正前端回归脚本：Tabs 需先派发 mousedown 才能激活，抽屉动画结束前不可点击，关闭态对话框需等待卸载。

### 文档

- README 与 docs/ops.md 补充开发态必须使用 PM2 启动，以及未明确要求时不重建镜像、不启动或重启 Compose 服务的边界。
- docs/ui-standard.md 更新布局尺寸、组件与样式优先级、动效来源。

### 验证

- `corepack pnpm run build` 通过。
- Chromium 109 回归通过：23 个深链接、5 个工作区、1366/1024/390 视口、全局搜索、表格、文件预览与错误重试。

## Unreleased
- 重做智能体能力配置：接入真实技能与知识库目录选择、搜索筛选及旧标识移除；MCP 仅保存经校验的标识。
- 更新工具集目录与逐行工具标识，保留旧成果交付配置的显式移除入口。
