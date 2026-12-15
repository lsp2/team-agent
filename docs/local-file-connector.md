# 本地文件连接器

## 使用

1. 在支持 .NET Framework 4.8 的 Windows 7 SP1 上，从「连接器 → 本地文件连接器」下载安装包。打开安装包，运行 install.cmd 注册当前 Windows 用户的客户端，再从 Chrome 109 的扩展管理页加载包内的 extension 目录。
2. 登录工作台，在扩展菜单点「在当前页启用扩展」。本机窗口显示工作台地址和账号，在这里逐个添加目录并设置别名。每个目录默认只读，可单独授权写入和删除。为了让权限可预测，授权目录之间不能互相包含。
3. 智能体的「能力配置 → 连接器」中启用本地文件连接器。会话期间保持 Chrome 和工作台打开。覆盖和移动、删除需要在本机确认，超时后迟到的确认不会执行。
4. 删除内容移动到原授权目录的 .team-agent-trash，可从 Windows 文件管理器手动恢复。扩展菜单可重新打开授权窗口或断开连接。

## 工具

| 工具 | 支持 |
| --- | --- |
| 本地文件 | 获取授权目录、列出子目录、分页读取文本、写入文本、创建目录、复制文件、移动和重命名、可恢复删除 |
| Word | DOCX 正文读取、新建、追加段落、替换正文文字 |
| Excel | XLSX 工作表清单、新建、A1 单元格区间读取、写入和清空。返回公式及缓存值，写入支持文字、数字和布尔值 |
| PowerPoint | PPTX 页码和文字读取、新建、追加文字页、替换文字、删除指定页 |

可先把只读目录里的 Office 模板复制到可写目录，再操作副本。已有文件编辑只更新涉及的 OOXML 内容，复杂版式渲染、公式重新计算、旧 Office 二进制格式和宏不在首版范围。Office 文件处理上限为 32 MiB。普通文件复制上限为 512 MiB，本地读取返回有限片段。文件不会自动同步到个人文件或知识库。

## 权限边界

平台在领取和授权工具任务时检查租户、用户、会话及智能体绑定。浏览器扩展使用固定 ID 连接原生宿主。原生宿主按工作台完整来源和平台账号加载本机授权，使用当前 Windows 用户身份，只接收规定的操作。盘符、父级跳转、目录联接点、重解析点和文件硬链接超出授权能力。删除和写入前重新校验本机授权，并检查任务是否过期。工具返回的目录名和文件片段会送回当前会话，模型供应商可收到这些片段。生产入口应使用 HTTPS。

## 构建发布

用后端现有的 Python 环境生成空白文档模板。在 Windows 构建机上编译 WinForms 客户端并和扩展一起打包。

    (cd backend && uv run --frozen python ../scripts/build-local-file-templates.py /tmp/team-agent-local-templates)

    powershell -File scripts/build-local-file-client.ps1 -Templates <模板目录> -Archive <输出目录>/team-agent-local-files.zip

把 ZIP 放到 backend/app/local_file_extension/dist/team-agent-local-files.zip。开发 API 会直接提供下载。离线 Docker 镜像打包前放入此文件，API 镜像会包含它。生成的二进制和安装包由发布过程保管，不写入 Git。
