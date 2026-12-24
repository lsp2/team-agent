# 智能体工作台界面开发标准

前端基线为 React 19、TypeScript、Vite、Tailwind CSS 3.4.17、shadcn/ui 和 pnpm 10.28.2，界面骨架来自 shadcn-admin 2.2.1。Tailwind 停留在 3.x，不使用 oklch、color-mix 等 Chrome 109 不支持的写法。客户端验收目标为内网 Windows 7、Chrome 109.0.5415.120。所有页面资源、组件和图标均随前端镜像发布。

## 最高优先级的组件要求

默认使用官方 shadcn/ui 组件和原版样式。智能体与对话使用官方 shadcn AI Elements。同类控件使用相同的官方组件与变体。这条规则优先于下文的布局示例和此前的局部实现。

资源归属和共享类型统一显示为「个人」「平台」「群聊」，平台资源的菜单、权限名称、审核说明和提示使用「平台版」等一致文案。

圆角、边框、背景、阴影、内边距、分区间距及交互状态由官方组件决定。尺寸和变体使用组件提供的 `size` 与 `variant`。只有用户明确要求时才定制组件外观，定制范围限于该要求涉及的位置。Tailwind 工具类用于业务容器的布局、外部间距和响应式。

## 导航与信息架构

全平台统一采用顶部 Header、左侧菜单、右侧内容的布局，概览页也使用同一外壳。Header 显示当前位置和全局搜索。左侧菜单顶部是工作台 Logo，点击返回概览。左下角显示当前账号，点击打开账号菜单并可退出登录。桌面通过菜单与内容之间的分隔线展开或折叠菜单，折叠时 Logo 和账号分别只显示图标与头像。左侧菜单按五个工作区分组，当前模块显示选中态；菜单和内容独立滚动。768px 以下收起左栏，点击内容左缘的分隔线打开左侧 Sheet，选中模块或按 Escape 后关闭。搜索按钮和 Ctrl+K 打开 Dialog，可按标题或能力搜索。模块 ID 用作稳定哈希地址。

| 工作区 | 页面 | 参考实现 |
| --- | --- | --- |
| 工作台 | 平台概览，工作流 → 业务 → 任务的执行路径 | src/pages/overview.tsx |
| 智能体 | 智能体与草稿目录、专家团目录、会话与工具预览 | src/features/agents/、src/pages/resource-list.tsx、src/pages/chat.tsx |
| 能力中心 | 技能库与智能体分组、连接器接入方式、知识库文档与检索 | src/pages/connectors.tsx、src/pages/knowledge.tsx |
| 任务运营 | 四阶段协作看板、三栏单智能体定时任务、工作流画布、业务、任务与进化 | src/pages/operations.tsx、src/pages/workflow.tsx、src/config/resource-views.ts |
| 平台治理 | 平台设置、租户、用户、角色、外部服务、审批、审计、链路、服务账号和运行时 | src/pages/platform-settings.tsx、src/pages/user-directory.tsx、src/pages/role-permissions.tsx、src/pages/audit.tsx |

页面位于 frontend/src/pages/，路由映射在 src/App.tsx。新增业务页时，在 backend/app/catalog.json 登记模块，在 src/components/layout/data/sidebar-data.ts 中指定所属工作区，在 src/components/module-icon.tsx 映射图标，并在 App.tsx 增加分支。模块 ID 作为哈希地址，沿用可保持收藏和深链接有效。

## 视觉规范

| 使用场景 | 语义类与颜色 | 开发规则 |
| --- | --- | --- |
| 页面与表面 | bg-background / bg-sidebar / bg-card #FFFFFF | 顶栏、左侧菜单和整块右侧内容统一使用白色。局部区域用边框、留白及语义强调色区分 |
| 正文与次要信息 | text-foreground #1D2738；text-muted-foreground #59677B | 24–30px 页面标题，16px 区块标题，14px 正文，12px 分组和说明 |
| 主操作与选中项 | text-primary / bg-primary #345AC8；bg-accent #EDF2FF | 主操作使用蓝色。选中导航同时有字重、底线或浅蓝底以及可访问状态 |
| 分隔与空状态 | border-border #E1E5ED；bg-muted #F6F7FA | 各组件沿用官方边框和圆角。无数据时使用官方 Empty 及语义图标，紧凑区优先用图标表示，保留可访问名称；必要时补充原因或操作入口 |
| 错误与焦点 | text-destructive #B42336；outline-ring #345AC8 | 错误提供文字和可执行的恢复方式。键盘焦点使用可见轮廓 |

颜色统一取自 frontend/tailwind.config.cjs。页面容器由 App.tsx 的外壳统一提供，最大宽度 1440px，水平内边距为 16、28、40px，主要区块间距 20px。组件内边距及内部控件间距使用官方定义。Header 单行显示，桌面左栏宽 208px，1280px 起为 228px。长内容只在所属容器内滚动。

Lucide 图标使用本地依赖。行内图标 16px，面板入口约 20px。字体优先使用平台本机字体，Windows 中文回退到微软雅黑。页级 h1 由全局 Header 提供，内容区从页签、工具栏或首个面板开始。区块标题使用 h2。控件必须有可访问名称；纯图标操作提供 aria-label。

## 组件与样式优先级

1. 所有前端任务先查仓库和官方注册表的 shadcn/ui 组件。普通弹窗用 Dialog，危险操作用 Alert Dialog，局部自定义滚动用 Scroll Area，抽屉用 Sheet。层级、焦点、遮罩与键盘操作交给组件。
2. 智能体交互和对话优先用 [shadcn AI Elements](https://ui.shadcn.com/docs/ai-elements)。消息、提示词输入、附件、来源、工具调用状态和会话滚动按业务需要选用现成组件，并复用平台状态和后端 API。
3. 组件及其资源随前端在内网发布。先复用仓库中与官方注册表一致的源码，缺少组件时从官方注册表安装。保留组件结构，按需适配 Chrome 109 不支持的语法，并核对适配前后的样式和交互。缺少完全匹配的组件时，先组合现有官方组件。用户明确要求的自定义样式在变更记录中注明适用范围。
4. Dialog 标题与说明放在 DialogHeader；长内容只在 ScrollArea 内滚动，表单外层操作放在 DialogFooter。通过 useId 生成 form id，让 footer 的提交按钮使用 form 属性关联表单。短弹窗保持内容收缩，删除确认继续使用 AlertDialogHeader 与 AlertDialogFooter。


5. 问卷用官方 Questionnaire 与 Card 组合。固定选项和自填框使用同一组主题色。会话行右键使用官方 Context Menu，重命名用 Dialog，删除用 Alert Dialog。
6. 滚动区域采用最小包裹。在需要滚动的内容或列表容器外使用 Scroll Area。标题、页签、分类导航和操作区留在滚动区之外。双栏能力配置只滚动右侧内容。表单和可聚焦列表在滚动视口内留足焦点轮廓空间，默认给 ScrollArea 设置 `viewportClassName="p-1.5"`。用键盘检查视口四边的控件，尤其是首尾项，应能完整看到焦点轮廓。

## 按任务选择页面结构

- **目录与治理记录**使用 shadcn Table。表头描述具体业务字段，角色目录区分内置和自定义角色。空目录说明实际接入状态。
- **交互工作区**按任务分区。对话保留会话列表、消息区与可开关的文件预览。浏览器执行使用独立的 Chrome 任务窗口。工作流保留画布和输入输出抽屉。知识库分开目录、文档、文件预览、检索、图谱、授权与设置。
- **任务管理**区分三种对象。协作看板按阶段分列，单智能体自动化按智能体、定时任务和详情三栏排列，业务任务目录使用语义表格。
- **配置与接入**按服务领域分组。平台配置标签切换设置项；连接器分别展示本地客户端、浏览器扩展、远程连接和 OAuth。地址已配置、健康检查成功和未接入应分别表达。
- **操作与状态**使用 shadcn/ui 的 Button、Input、Badge、Card 和共享 Panel。模块定义、暂缺数据和真实运行结果分别表达。统计未知用“—”，真实零值用 0；未实现的操作不可提交。

## 状态、表格与文件

1. **全局状态使用 TanStack Query。** 在 src/state/queries.ts 定义模块目录、集成状态与连接器状态的 useQuery，main.tsx 提供 QueryClient。跨路由复用缓存，刷新通过 invalidateQueries 触发，失败不自动重试并给出重新连接入口。页内菜单、面板和输入焦点使用组件局部状态。
2. **目录与记录使用 shadcn Table。** 公共 Table 容器统一使用专家团样式的圆角、边框和卡片底色。表格提供可访问名称和列标题，过宽时在表格容器内横向滚动。支持查看、编辑、停用、删除等操作的列表，在末列设置“操作”并靠右对齐，每个按钮直接针对该行，重复按钮的可访问名称包含业务对象名称。表格内的文字按钮使用带底色的 shadcn Button，常规操作用 `outline`，删除等操作用 `destructive`。表格日期按客户端时区显示为 `yyyy/MM/dd HH:mm`，使用 24 小时制。状态用 shadcn Badge 和语义色表示，并保留文字标签。「个人」和「团队」统一复用 ScopeBadge，个人使用官方 Badge 的 secondary 变体，团队使用黑底白字。其余徽标使用 outline。智能体管理采用个人、团队页签，草稿和已发布智能体在同一卡片列表中按状态筛选。卡片支持点击打开配置，更多菜单使用 shadcn Dropdown Menu，删除使用 destructive 菜单项。卡片使用官方 Card 的圆角与阴影，局部采用紧凑间距。标题区排列图标、名称、圆点状态与更多菜单，描述保留两行，浅色标签单行展示，超出宽度的标签折叠为 +n 徽标，创建者和时间位于卡片底部。可点击的卡片通过背景、边框和阴影提供悬浮反馈。智能体与技能目录复用 CardGrid，列数由外部容器宽度分档决定，每列等宽，内容截断在卡片内部；页面滚动条预留空间，列表数量变化不应改变列数。混合列表中的草稿另加草稿徽标。专家团在操作列使用配置、更多、删除图标，删除图标按钮使用 `destructive`。智能体、草稿和专家团的抽屉不编辑可见性或草稿状态，团队操作从列表菜单发起。筛选和刷新成组放在页签及新增入口下方、表格上方。表格工具栏的搜索框、筛选下拉和刷新按钮统一使用 32px 高度。具有明确选项的字段使用条件筛选，分页列表在服务端先筛选再分页。未接入的业务只展示现有数据或空状态。
3. **电子表格使用 Handsontable。** 需要电子表格单元格操作时按需加载 DataGrid，保留 `relative isolate z-0` 容器，让固定表头和网格覆盖层留在页面内容的堆叠上下文内。Dialog、AlertDialog、Sheet 统一通过 Portal 挂载，遮罩与弹窗在页面内容之上。修改层级后，用实际鼠标点击以及 `elementFromPoint` 验证重叠区域的命中目标。保留 MIT 版 Handsontable 6.2.2，升级时重新验证授权和 Chrome 109 兼容性。
4. **新增与请求恢复。** 新增按钮打开 shadcn Dialog；请求失败时用 Sonner 告知原因并提供可执行的重试入口。提交成功后关闭 Dialog、刷新受影响列表并显示成功提示；刷新后的空列表显示明确空状态。
5. **操作结果使用 shadcn Sonner。** 应用根组件只挂载一个 Toaster。新建、保存、启用、停用、删除及上传完成在服务端确认后发布成功消息。表单校验、可重试错误、请求中状态和传输进度保留在相关界面。消息应能明确用户刚完成的操作。
6. **删除需要具名二次确认。** 显示对象名称及实际影响，默认聚焦取消。提交时禁用重复操作，失败保留弹窗并就地显示原因，成功后刷新受影响的列表。治理删除由服务端在租户锁内复查当前权限、角色可委派性和用户或角色保护条件。用户删除保留 ID 和历史角色，解除活动角色关联、撤销会话并释放登录名。内置角色和仍分配给有效记录的角色受保护，删除自定义角色时检查版本。
7. **文件预览共用 FilePreview。** 源码和文本使用官方 AI Elements Code Block。PDF、Office、表格、图片和 Markdown 使用 Open File Viewer 的 React 适配包，外层工具栏、加载、错误和空状态使用 shadcn 组件。对话和知识库通过同源授权读取文件。渲染插件及 Worker、字体等资源随应用部署。
8. **包管理使用 pnpm。** 在 frontend/ 执行 corepack pnpm install --frozen-lockfile、corepack pnpm run build。提交 package.json 和 pnpm-lock.yaml。Docker 构建使用相同的包管理器与锁文件。

## 验收

- 对照官方注册表核对组件结构、尺寸、变体及默认样式。自定义样式须能对应到用户明确提出的要求。
- 在 1366×768、1024×844、390×844 视口检查导航、表格、画布和预览，正文不得导致整页横向溢出。
- 验证 23 个深链接、全局搜索与 Escape、配置分页、表格列头及单元格、文件切换、错误重试和浏览器刷新。列表操作还需覆盖逐行编辑、取消删除、确认删除、列表更新与 Sonner 提示。
- 在工程根目录用 node frontend/tests/workspace.browser.cjs <入口URL> 运行 Chromium 109 回归。脚本使用 puppeteer-core 19 与 @sparticuz/chromium 109。NODE_PATH 可指定独立测试工具目录。为 `WORKSPACE_UI_TENANT`、`WORKSPACE_UI_USERNAME`、`WORKSPACE_UI_PASSWORD` 提供专用测试租户及所有者账号，租户 ID 使用 `ui-check-<十六进制标识>`。回归包含创建与删除测试对象，用完后清理专用测试数据。
- 发布须通过前端类型检查、锁文件构建、真实浏览器回归和同源资源检查，并更新前端镜像、Compose 和离线校验文件。Windows 7 真机用于最终补丁版本和字体效果验收。
