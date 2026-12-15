---
name: 连接器插件开发
description: 为 Team Agent 开发和发布兼容 Win7 Chrome 109 的自定义连接器。
---

# 连接器插件开发

以仓库的 `scripts/connector-example` 为起点。将工具实现放在扩展包内的 JavaScript 中，每个工具在 `team-agent-connector.json` 声明一次，并在后台的工具处理表注册同名函数。示例只返回输入文本，可以用来验证整个接入链路。

## 安装包

- ZIP 根目录含 Chrome MV3 的 `manifest.json` 和 `team-agent-connector.json`。Chrome 最低版本设为 109，使用该版本已有的 API。
- 工具清单填写 `protocol: 1`、稳定的 `id`、每次打包新生成的 32 位小写十六进制 `build_id`、与 Chrome 清单相同的 `version`、工具数组 `tools`。ID 和工具名由小写字母、数字和下划线组成，字母开头，最多 24 字符。
- 每个工具填写 `name`、`description` 和 `parameters`。参数以名称为键，填写 `description`、`type` 和 `required`。支持 string、integer、number、boolean、array 和 object。最多 24 个工具，每个工具最多 24 个参数。
- 在插件中声明实际需要的 Chrome 权限和目标站点范围。工具实现随安装包发布。API 凭据或本机路径授权应留在用户自己的环境中。

## 工作台协议

- 仅在部署指定的工作台源、主框架和扩展已启用时接受工具调用。示例扩展菜单为每个部署提供启用和停用控制。
- 使用工作台同源的消息通道 `team-agent-connector/1`。接收 `probe` 后发送 `status`，带 `slug`、`version`、`build_id`、`enabled`。启停时主动发送状态。
- 接收与自身 ID、版本和构建标识一致的 `invoke`。包含 `id`、`slug`、`version`、`build_id`、`tool`、`arguments`。后台按注册工具表执行，返回 `result` 消息并带回相同的 `id` 和 `slug`。结果使用 `text` 或 `error`，长度分别不超过 8000、500 字符。长操作需在 35 秒内返回，任务停止后平台会丢弃迟到结果。
- 用 `python3 scripts/package-connector-example.py <工作台源> <输出 ZIP>` 打包，上传 ZIP 时填写名称、描述和版本。发布更新时保留原 ID 并递增版本号，已绑定的智能体继续引用该连接器。
- 在目标 Win7 Chrome 109 安装并启用扩展后，到智能体配置勾选。用对话请求执行工具并核对结果。删除后确认旧配置无法保存、智能体和模板已移除对应绑定。
