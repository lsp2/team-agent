# 首期框架实施顺序

1. 在宿主机数据盘 /srv/agent-dev建立模块目录与测试。验证模块唯一性、导航路由和插件状态。
2. 建立 FastAPI 应用、配置与请求上下文，编写模型和知识库适配器。通过模拟 HTTP 传输检查路径、方法、请求与响应、超时、认证和凭证隔离。
3. 建立 Vue 与 TypeScript 页面，以后端目录生成导航，覆盖概览、详情与集成状态。按 Chrome 109 构建资源。
4. 用 uv 锁定后端依赖，用 pnpm 锁定前端依赖，PM2 启动开发进程，检查同源 API 与构建。
5. 构建独立镜像，用 Compose 启动并从内网入口验证页面和健康检查。记录交付路径、端口及真实环境验收边界。

## 后续开发计划

1. **合并工作流和业务中心（待开发）。** 在侧栏提供一个模块入口，模块内保留工作流定义、业务配置和执行结果各自的操作路径。工作流节点编辑使用 FlowGram.AI，实现画布上的节点配置和连线。保留任务中心对业务的引用，实施时处理原有入口的兼容。参考 [FlowGram.AI 官方文档](https://flowgram.ai/guide/getting-started/introduction.html)。
2. **统一平台内文件预览（已接入）。** 对话和知识库通过 Open File Viewer 共用预览组件，支持 PDF、DOCX、XLS/XLSX、PPTX、CSV/TSV、ODS、常见图片和文本。预览通过现有同源授权文件接口获取文件，单份预览上限为 16 MiB。PDF 使用随前端部署的 PDF.js legacy Worker、CMap、标准字体和 WASM。Windows 7 / Chrome 109 仍以客户端验收为准。参考 [Open File Viewer 官方文档](https://open-file-viewer-workspace.void.app/#docs)。

### Office 附件读取

在「智能体管理 → 能力配置 → 工具」勾选 Office 工具集并保存。启用后，对话可提取当前 Office 附件的有限摘要，并从当前会话近期附件按章节、表格、工作表区域或幻灯片按需读取。Excel 区域读取会返回公式原文。对话工具记录显示文件及读取范围。

API 的后台对话任务通过本地 stdio 启动 `timeverse-office-doc-mcp`，依赖由 `backend/uv.lock` 固定。开发态随 PM2 的 API 进程运行，Compose 镜像使用同一锁文件。每次解析使用独立的临时目录和子进程，API 只传入已授权附件与指定的只读操作。每次调用前后均检查当前登录会话、角色权限、智能体配置及上传记录。

单文件上传仍支持 512 MiB。Office 解析首版最多 12 MiB，ZIP 声明的解压体积上限为 32 MiB。每个 API 进程最多同时解析 2 份，单次排队和解析预算 15 秒。Excel 每次最多读取 1,000 个单元格。首版格式为 `.docx`、`.xlsx`、`.pptx`，支持读取其中已有的文字。解析在服务器本地执行，传给模型的正文使用智能体已配置的模型供应商。原文件预览继续使用 Open File Viewer。
