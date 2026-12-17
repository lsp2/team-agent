# 本地文件连接器

## 使用

1. 在「连接器 → 本地文件连接器」点击最新版本。外层 local-file-processor-版本号.zip 内含「本地文件处理器-版本号.zip」和「本地文件处理器-版本号.exe」。在 Win7 SP1 双击 EXE 会打开图形化目录授权窗口。将扩展 ZIP 拖入已开启开发者模式的 chrome://extensions/。
2. 登录工作台，在扩展菜单点击「在当前页启用扩展」，把工作台账号和本机客户端配对。回到客户端窗口选择工作台、添加目录、设置权限。之后也可以直接运行 EXE 管理授权。扩展负责把已配对账号的工具请求转交本机，客户端在本机检查目录权限并执行操作。
3. 智能体的「能力配置 → 连接器」中启用本地文件连接器。会话期间保持 Chrome 和工作台打开。点击关闭或窗口右上角的 × 后，EXE 收起到系统托盘。双击托盘图标可以恢复窗口，右键选择「退出」结束图形进程。
4. 可在某个已允许写入的目录勾选「覆盖文件免确认」。默认覆盖会确认，移动、删除仍需要确认。超时后迟到的确认不会执行。
5. 删除内容移动到原授权目录的 .team-agent-trash，可从 Windows 文件管理器手动恢复。扩展菜单可重新打开授权窗口或断开连接。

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

客户端使用 i686 MinGW-w64 交叉编译，目标为 Windows 7 SP1，兼容32位和64位系统。常规构建只生成 EXE 和扩展 ZIP，不需要签名私钥。扩展 manifest 保留现有公开 `key`，以维持扩展ID和本机宿主绑定；该公钥随源码管理，不是私钥。

    bash scripts/fetch-local-file-native-deps.sh /tmp/team-agent-native-deps
    (cd backend && uv run --frozen python ../scripts/build-local-file-templates.py /tmp/team-agent-local-templates)
    (cd backend && uv run --frozen python ../scripts/build-local-file-extension.py --output /tmp/team-agent-local-extension)
    bash scripts/build-local-file-client.sh /tmp/team-agent-local-templates /tmp/team-agent-local-extension /tmp/team-agent-native-deps <输出目录>

构建输出 `TeamAgent.LocalFiles.exe`、`TeamAgent.LocalFiles.zip` 和包含二者的发布 ZIP。EXE内嵌同一份扩展 ZIP。平台校验版本、固定扩展公钥、包路径和EXE内嵌内容一致性；发布仍受「更新连接器工具」权限控制。兼容读取和发布历史签名CRX包，但新包不再依赖CRX和私钥。

首次内置部署将 EXE 和扩展 ZIP 放入 `backend/app/local_file_extension/dist`。平台下载时保持原有外层英文包名，内含中文名称的EXE与扩展ZIP。后续发布保存于对象存储和数据库。更新时运行新EXE并安装同版本扩展；本机目录授权和工作台绑定继续保留。

旧签名私钥存于原Windows构建端 `%LOCALAPPDATA%\TeamAgentRelease\signing\local-file-extension.pem`，仅用于历史CRX维护，不再是常规打包前提，也不应提交到Git。
