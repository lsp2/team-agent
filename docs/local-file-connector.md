# 本地文件连接器

## 使用

1. Windows 7 SP1 首次使用需安装 [.NET Framework 4.8 官方离线运行库](https://support.microsoft.com/en-gb/servicing/dotnetframework/2019/10/microsoft-net-framework-4-8-offline-installer-for-windows)。安装可能需要管理员权限与重启。
   在「连接器 → 本地文件连接器」点击最新版本。外层 ZIP 名为「本地文件连接器安装包-版本号.zip」，内含 TeamAgent.LocalFiles.exe 和「本地文件连接器-版本号.zip」。双击 EXE 后，在 Chrome 扩展管理页开启开发者模式，加载安装器提示的目录。也可以单独解压扩展 ZIP 后加载该目录。
   如果先前加载了受限的 CRX，先移除该 CRX，再加载目录。原生客户端按账号保存的目录授权会保留。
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

先生成模板和签名扩展，再在 Windows 构建机编译客户端。发布者应始终使用与扩展 manifest 公钥匹配的同一把私钥，单独保管私钥。

    (cd backend && uv run --frozen python ../scripts/build-local-file-templates.py /tmp/team-agent-local-templates)
    (cd backend && uv run --frozen python ../scripts/build-local-file-extension.py --signing-key <签名私钥> --output /tmp/team-agent-local-extension)

    powershell -File scripts/build-local-file-client.ps1 -Templates <模板目录> -ExtensionPackage <扩展打包目录> -OutputDirectory <输出目录>

将版本号与「上传版本」所要求的版本保持一致。具有「更新连接器工具」权限的账号上传构建生成的版本 ZIP。应用校验签名、扩展 ID 及版本，在同一租户内同时发布 EXE 和 CRX。用户下载时平台将已验证签名的 CRX 中的扩展 ZIP 原样放入外层发布包。更新时重新运行包内 EXE，再在扩展管理页重新加载原扩展目录。客户端授权和扩展工作台绑定继续保留。

部署首次内置版本时，把 TeamAgent.LocalFiles.exe 和 TeamAgent.LocalFiles.crx 放到 backend/app/local_file_extension/dist，离线 API 镜像将包含这两个文件。后续通过平台发布的版本保存在对象存储和数据库中。
