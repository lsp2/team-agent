---
name: 连接器插件开发
description: 根据需求直接开发兼容 Win7 Chrome 109 的连接器，并将可安装 ZIP 交付到当前会话的个人文件目录。
---

# 连接器插件开发

## 目的与默认行为
用户选择本技能并描述功能，就是授权开发并交付插件。需求足够时立即实现，不再询问“是否开始”“是否生成”“要不要打包”。仅缺少决定功能的必要信息时提问；名称、初版版本号等可合理默认。不要把方案、代码块或让用户自行打包当成交付。
最终产物是完整可安装的连接器 ZIP，保存在【个人文件 → 当前会话目录】，会话侧栏可以看到并下载。不是开发服务器路径，不是用户本机目录，也不是知识库；无需要求用户提供保存路径。

## 可用能力与保存方式
- 以本轮实际工具定义为准。使用 `save_session_file` 直接打包并保存；无需终端、Python、仓库访问或本地文件连接器。
- ZIP 调用格式：`{"name":"插件名称-1.0.0.zip","entries":[{"path":"manifest.json","content":"完整 JSON 字符串"},{"path":"team-agent-connector.json","content":"完整 JSON 字符串"},{"path":"background.js","content":"完整 JS 源码"}, ...]}`。
- `entries` 每项只有 `path` 和 `content`，content 是 UTF-8 源码字符串。调用的 JSON 字符串需正确转义。ZIP 不传顶层 `content`、`source_file_id`、base64、二进制、服务器路径、命令或下载 URL。不要先用文本保存工具逐个写 JS，也不要把 ZIP 假装成 JSON 文件。
- 源码总量最多 80 KiB、最多64个条目。包根目录必须直接包含两份清单，不额外套目录。后端负责压缩、协议校验和写入当前会话目录。按工具反馈修正参数或缺失文件后重试；保存成功才可宣称已交付。
- 若本轮没有 `save_session_file`，明确说明需要为该智能体启用【平台文件】工具集；不要虚构写入成功，也不要以等待开工确认为由停住。

## 工作步骤
1. 从用户需求确定工具名称、参数、目标网页/接口、返回结果和错误行为。一个工具完成一项明确操作，业务逻辑必须真实实现。
2. 参考下附完整骨架，按需修改工具处理函数、清单、权限。骨架已包含工作台启用、状态探测、调用和结果桥接；不要只交付 echo 示例。
3. 生成 `manifest.json`、`team-agent-connector.json`、`background.js`、`content.js`、`popup.html`、`popup.js` 以及实际引用的资源。使用扩展菜单在当前页启用工作台，不把部署 IP 写死。
4. 自检后调用 `save_session_file`，一次提交全部源码。保存失败则依据具体错误修正，不能把失败当完成。
5. 最终简洁说明成品名称、已保存到当前会话个人文件目录、主要功能和必要安装/接入步骤。根据工具实际结果提供文件信息；用户安装后可在【连接器】上传该 ZIP，再为智能体启用。开发不等于自动发布，不擅自上传发布。

## 平台规范
- 兼容 Windows 7、Chrome 109.0.5414.120，Chrome MV3，`minimum_chrome_version: "109"`。只使用109已有API，不使用 `chrome.userScripts.execute` 等新版API。不依赖公网CDN、在线资源或远程可执行代码；脚本随包发布。
- 工具清单：`protocol: 1`、稳定的 `id`、每次生成新的32位小写十六进制 `build_id`、与 Chrome 清单相同的 `version`、`tools`。初版1.0.0，更新保留ID并递增版本。
- ID和工具名：字母开头的小写字母/数字/下划线，最多24字符。工具最多24个，各最多24个参数。
- 工具参数是按名称索引的字典：`{"query":{"description":"检索词","type":"string","required":true}}`，不是 JSON Schema 的 properties/required 数组。支持 string、integer、number、boolean、array、object。参数和实际处理函数保持一致。
- 使用消息通道 `team-agent-connector/1`。probe → status 含 slug/version/build_id/enabled；invoke校验 slug/version/build_id，result回传相同id/slug。结果text≤8000字符，error≤500字符；长任务35秒内返回。
- 只接受用户在扩展菜单启用的工作台源和主框架消息。启用状态持久化并主动通知，刷新可恢复。按实际业务声明权限/host_permissions，不把账号口令或令牌写进安装包。

## 验收标准
- 用户需求对应的操作有完整实现，无 TODO、伪造结果、占位函数；参数校验与异常返回清楚。
- 两份清单版本一致，build_id有效，工具声明与处理表一一对应。manifest引用的脚本、页面、资源全部入包，popup内脚本引用一致。
- 状态探测、启停、工具调用、失败返回和关联ID链路完整；使用Chrome109支持的能力。
- 保存工具已返回成功的文件id、name、size，文件属于当前会话目录。后端校验通过仅表示包结构和协议合格，未在用户浏览器执行过就不得声称已实机验证。

## 可直接改造的完整骨架
下附骨架是技能的一部分，无需读取服务器仓库。替换连接器ID、build_id、工具声明和处理函数；其余桥接逻辑保留。
