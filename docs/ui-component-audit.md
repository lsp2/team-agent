# UI 组件来源核查

核查日期为 2026-12-05。逐个比较 `frontend/src/components/ui` 的 42 个文件及 `frontend/src/components/ai-elements` 的 3 个文件。参考 shadcn New York、New York v4 注册表、仓库留存的注册表源码、AI Elements 发布源码和 shadcn-admin 参考模板。判断源文件完全一致时，只归一化项目导入别名和同一基础依赖的导出路径。另检查共享目录其余文件，并搜索功能页中自组装的通用交互。

## 基础组件来源

| 结果 | 数量 | 组件 |
| --- | ---: | --- |
| 与核查到的官方注册表源码一致 | 7 | Badge、Breadcrumb、Context Menu、Empty、Popover、Sonner、Tabs |
| 与 shadcn-admin 参考模板源码一致 | 5 | Avatar、Collapsible、Label、Separator、Skeleton |
| 与上游有差异的派生组件 | 33 | Alert Dialog、Alert、Attachment、Bubble、Button、Card、Checkbox、Combobox、Command、Context、Code Block、Dialog、Dropdown Menu、Field、File Tree、Hover Card、Input Group、Input、Item、Message Scroller、Message、Progress、Questionnaire、Resizable、Scroll Area、Select、Sheet、Sidebar、Switch、Table、Textarea、Tooltip、Trace |

45 个基础组件文件都能匹配到上游来源。33 个派生组件的差异包括代码格式、导入、Tailwind 语法适配、视觉样式以及业务行为。例如 Table 新增了统一边框和滚动外层，Scroll Area 扩展了滚动方向参数，Command 增加了对文件类型图标的样式例外。仅凭文件差异无法推断每处改动的历史动机。

另有 **24 个**共享 TSX 文件位于上述两目录之外。它们主要是项目界面组合、格式映射和第三方集成。

- **布局和导航 8 个**。AppSidebar、AppTitle、Header、Main、NavGroup、NavUser、TeamSwitcher、ModuleIcon。
- **通用组合和业务交互 12 个**。DeleteConfirmation、EmptyView、ModuleTabs、Panel、RequiredMark、ScopeBadge、SearchDialog、StatusBadge、TableEmptyState、TableFilter、TableRowActions、ResourceCreator 与用户名头像所在的 `username-avatar.tsx`。
- **文件及数据集成 4 个**。DataGrid、FilePreviewFeedback、FilePreview、FileTypeIcon。

## 功能页内可替换的交互

| 位置 | 当前实现 | 可复用的官方实现 |
| --- | --- | --- |
| 平台全局搜索 | 用 Dialog、Input 和滚动列表自行实现过滤及结果选择 | CommandDialog、CommandInput、CommandList 和 CommandItem。[Command](https://ui.shadcn.com/docs/components/radix/command) |
| 进化中心、审批治理、用户管理、知识库检索结果 | 各自组合上一页与下一页的 Button | Pagination。客户端页码和游标继续由业务层维护。[Pagination](https://ui.shadcn.com/docs/components/radix/pagination) |
| 智能体对话输入 | 使用官方示例所用的 Input Group、Attachment 和 Dropdown Menu，另加外层样式、引用、草稿及上传逻辑 | 对齐 Prompt Input 的官方组合和默认外观。保留项目引用及传输逻辑。[Prompt Input](https://ui.shadcn.com/docs/ai-elements/radix/prompt-input) |

扫描到的隐藏文件输入用于浏览器选文件。官方 Prompt Input 示例也采用隐藏文件输入。智能体选取、技能绑定和专家选取中检查到的原生按钮由 shadcn Item 的 `asChild` 渲染，保留按钮语义和组件样式。文件预览、电子表格、分片续传属于业务能力。

## 参考来源

- [shadcn New York v4 Badge 注册项](https://ui.shadcn.com/r/styles/new-york-v4/badge.json)及 [Tabs 注册项](https://ui.shadcn.com/r/styles/new-york-v4/tabs.json)。
- [shadcn Questionnaire](https://ui.shadcn.com/docs/components/radix/questionnaire)。
- [AI Elements File Tree 发布源码](https://elements.ai-sdk.dev/api/registry/file-tree.json)及 [Code Block 发布源码](https://elements.ai-sdk.dev/api/registry/code-block.json)。
