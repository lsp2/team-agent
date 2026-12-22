# 技能包和脚本执行

上传 ZIP 时根目录必须包含 SKILL.md；支持 scripts、references、assets 等任意普通文件和目录。ZIP 上限 8 MiB，解压总量上限 16 MiB，单附件上限 4 MiB，SKILL.md 上限 256 KiB，最多 256 个条目。拒绝路径穿越、重复路径、符号链接、特殊文件、加密文件和异常压缩比。附件与技能记录持久化在数据库中，SkillHub 发布及个人库复制保存完整包。旧 Markdown 技能继续可用。

对话或自动化选择已绑定技能后，模型获得文件清单。read_skill_file 分页读取 UTF-8 文本。智能体还需启用终端工具集才能通过 run_skill_script 调用已有 Python 脚本，参数为 skill_id、path、args、stdin，结果包含 stdout、stderr 和退出码。每次调用重新校验用户身份、技能绑定、运行状态和能力配置。该工具提供已有脚本执行，暂不接受任意 shell 命令；脚本不直接访问个人网盘，输出可由智能体使用平台文件工具保存。

每个 API/Worker 进程最多同时准备一个脚本执行请求，避免大量技能包集中载入内存。沙箱服务统一限制同时执行数，默认 SKILL_SANDBOX_SLOTS=4，每次调用创建独立容器，半核 CPU、192 MiB 内存、32 个进程、30 秒执行期限、32 MiB 工作目录和 16 MiB 临时目录。脚本在非 root 用户下运行，无网络，无宿主机目录挂载，关闭额外 Linux capabilities，根文件系统只读。标准输出和错误输出各保留 16 KiB。容器在退出后自动删除。沙箱服务与 API/Worker 使用独立 Compose 网络，以 AGENT_SECRET_KEY 派生的内部令牌认证；仅沙箱服务持有 Docker socket，因此该服务属于部署环境的可信控制面。静态 Docker CLI 打入 API 镜像，运行镜像复用 API 镜像，更新仍可使用 app 镜像包。开发态由 PM2 启动沙箱，使用本机 Docker 和 python:3.11-slim-bookworm 镜像。

部署更新需同步 compose.yaml、.env.example（或在原 .env 增加 SKILL_SANDBOX_SLOTS）以及新版 API/Web 镜像；保留原数据库与对象存储卷。首次创建技能文件表由后端启动时处理。当前执行仅支持 Python 文件；可在后续为沙箱提供明确的依赖镜像或其他语言运行环境。
