# 智能体工作台界面开发标准

前端基线为 Vue 3、TypeScript、Tailwind CSS 3.4.17、shadcn-vue 和 pnpm 10.28.2。客户端验收目标为内网 Windows 7、Chrome 109.0.5415.120。所有页面资源、组件和图标均随前端镜像发布。

## 导航与信息架构

顶部导航切换五个工作区。首页利用全宽呈现运行概况、对话入口、业务执行路径、运行记录和服务接入。进入其他工作区时，左侧只列出本区模块；1024px 以下使用模块选择器。导航标题用于定位，模块 ID 用作稳定哈希地址。顶部“搜索模块”与 Ctrl+K 打开全局搜索，可按模块标题或能力条目搜索。Escape 关闭搜索。

| 工作区 | 页面 | 参考实现 |
| --- | --- | --- |
| 工作台 | 平台概览，工作流 → 业务 → 任务的执行路径 | src/Overview.vue |
| 智能体 | 智能体与模板目录、专家团目录、会话与工具预览 | views/ResourceList.vue、views/ChatView.vue |
| 能力中心 | 技能库与智能体分组、连接器接入方式、知识库文档与检索 | views/ConnectionView.vue、views/KnowledgeView.vue |
| 任务运营 | 四阶段协作看板、三栏单智能体定时任务、工作流画布、业务、任务与进化 | views/OperationsView.vue、views/WorkflowView.vue、views/resourceViews.ts |
| 平台治理 | 平台设置、租户、用户、角色、外部服务、审批、审计、链路、服务账号和运行时 | views/PlatformSettings.vue、views/resourceViews.ts |

Overview.vue 和 views/ 下的页面均位于 frontend/src/。新增业务页时，在 backend/app/catalog.json 登记模块，在 frontend/src/workspaces.ts 中指定所属工作区，并在 ModuleIcon.vue 映射图标。沿用其模块 ID 可保持收藏和深链接有效。

## 视觉规范

| 使用场景 | 语义类与颜色 | 开发规则 |
| --- | --- | --- |
| 页面与表面 | bg-background #F8F9FC；bg-card #FFFFFF | 顶部导航、局部导航、面板均为白色。主工作区以浅灰底区分内容边界 |
| 正文与次要信息 | text-foreground #1D2738；text-muted-foreground #59677B | 24–30px 页面标题，16px 区块标题，14px 正文，12px 分组和说明 |
| 主操作与选中项 | text-primary / bg-primary #345AC8；bg-accent #EDF2FF | 主操作使用蓝色。选中导航同时有字重、底线或浅蓝底以及可访问状态 |
| 分隔与空状态 | border-border #E1E5ED；bg-muted #F6F7FA | 面板 1px 边框、12px 圆角；行间分隔比面板边界更轻。无数据时显示原因 |
| 错误与焦点 | text-destructive #B42336；outline-ring #345AC8 | 错误提供文字和可执行的恢复方式。键盘焦点使用可见轮廓 |

颜色统一取自 frontend/tailwind.config.cjs。页面使用 workspace-page，水平内边距为 16、28、40px，主要区块间距 20px。卡片常规内边距 20px，相关控件间距 8–12px。顶部导航在桌面为单行，窄屏工作区标签可横向滚动。长内容只在所属容器内滚动。

Lucide 图标使用本地依赖。行内图标 16px，面板入口约 20px。字体优先使用平台本机字体，Windows 中文回退到微软雅黑。每页一个 h1，每个内容区使用 h2。控件必须有可访问名称；纯图标操作提供 aria-label。

## 按任务选择页面结构

- **目录与治理记录**使用 ResourceList 和 DataGrid。表头描述具体业务字段；角色页区分四个内置角色定义与实际授权记录。空目录显示明确的接入状态。
- **交互工作区**按任务分区。对话保留会话列表、消息区与可开关的文件或浏览器调用预览。工作流保留画布和输入输出抽屉。知识库分开目录、文档、文件预览、检索、图谱、授权、同步与设置。
- **任务管理**区分三种对象。协作看板按阶段分列，单智能体自动化按智能体、定时任务和详情三栏排列，业务任务记录使用网格。
- **配置与接入**按服务领域分组。平台配置标签切换设置项；连接器分别展示本地客户端、浏览器扩展、远程连接和 OAuth。地址已配置、健康检查成功和未接入应分别表达。
- **操作与状态**使用 shadcn-vue 的 Button、Input、Badge、Card 和共享 WorkspacePanel。模块定义、暂缺数据和真实运行结果分别表达。统计未知用“—”，真实零值用 0；未实现的操作不可提交。

## 状态、表格与文件

1. **全局状态使用 alova。** 在 src/state/workspace.ts 创建统一实例和 useRequest 状态，根组件通过 provideWorkspaceState 提供，同一组件树通过 useWorkspaceState 共享。模块目录、模型与知识库配置状态、连接器状态跨路由复用。刷新和失败重试重新请求数据。页内菜单、面板和输入焦点使用组件局部状态。
2. **数据表格统一使用 Handsontable。** DataGrid 接收 columns、rows 和可访问名称，管理实例、宽度变化和卸载。本期使用 MIT 版 Handsontable 6.2.2 实现只读数据目录。后续增加编辑或升级版本时重新验证授权及 Chrome 109 兼容性。业务页不直接操作表格 DOM。
3. **文件显示使用 File Viewer 的 Vue 3 适配包。** FilePreview 按需加载 @file-viewer/vue3 和文本、图片 renderer。知识库和对话预览共用同一入口，浏览器本地读取 TXT、JSON、PNG、JPG/JPEG、GIF 与 WebP。预览和资料上传是两个操作，选择本地文件不会上传内容。新增文件类型时将所需 renderer、Worker 和资源打进内网镜像。
4. **包管理使用 pnpm。** 在 frontend/ 执行 corepack pnpm install --frozen-lockfile、corepack pnpm run build。提交 package.json 和 pnpm-lock.yaml。Docker 构建使用相同的包管理器与锁文件。

## 验收

- 在 1366×768、1024×844、390×844 视口检查导航、表格、画布和预览，正文不得导致整页横向溢出。
- 验证 23 个深链接、全局搜索与 Escape、配置分页、表格列头及真实单元格、文件切换、错误重试和浏览器刷新。
- 在工程根目录用 node frontend/tests/workspace.browser.cjs <入口URL> 运行 Chromium 109 回归。脚本使用 puppeteer-core 19 与 @sparticuz/chromium 109，NODE_PATH 可指定独立测试工具目录。UI_SCREENSHOT_DIR 用于导出概览与画布截图。
- 发布须通过前端类型检查、锁文件构建、真实浏览器回归和同源资源检查，并更新前端镜像、Compose 和离线校验文件。Windows 7 真机用于最终补丁版本和字体效果验收。
