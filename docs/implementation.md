# 首期框架实施顺序

1. 在宿主机数据盘 /srv/agent-dev建立模块目录与测试。验证模块唯一性、导航路由和插件状态。
2. 建立 FastAPI 应用、配置与请求上下文，编写模型和知识库适配器。通过模拟 HTTP 传输检查路径、方法、请求与响应、超时、认证和凭证隔离。
3. 建立 Vue 与 TypeScript 页面，以后端目录生成导航，覆盖概览、详情与集成状态。按 Chrome 109 构建资源。
4. 用 uv 锁定后端依赖，用 pnpm 锁定前端依赖，PM2 启动开发进程，检查同源 API 与构建。
5. 构建独立镜像，用 Compose 启动并从内网入口验证页面和健康检查。记录交付路径、端口及真实环境验收边界。

## 后续开发计划

1. **合并工作流和业务中心（待开发）。** 在侧栏提供一个模块入口，模块内保留工作流定义、业务配置和执行结果各自的操作路径。工作流节点编辑使用 FlowGram.AI，实现画布上的节点配置和连线。保留任务中心对业务的引用，实施时处理原有入口的兼容。参考 [FlowGram.AI 官方文档](https://flowgram.ai/guide/getting-started/introduction.html)。
2. **统一平台内文件预览（待开发）。** 使用 Open File Viewer 实现共享预览组件，供知识库、对话和其他资料入口复用。实施时将需要的渲染器和资源随前端打包，验证内网同源访问及 Windows 7 / Chrome 109 兼容性。参考 [Open File Viewer 官方文档](https://open-file-viewer-workspace.void.app/#docs)。
