# Skills Hub 接口约定

技能库通过部署配置连接自托管的 Skills Hub。服务端不会向 Hub 转发平台 API Key、Cookie、Bearer token 或其他用户凭证，Hub 目标地址不由浏览器请求参数决定，也不跟随重定向。

## 配置

下列变量由 API 进程读取。PM2 会从工程根目录的 `.env` 加载。Compose 部署启用此功能时，需要通过部署配置将两项变量传入 API 容器：

- `SKILLS_HUB_URL`：Hub 的基地址，例如 `https://skills.internal.example`。不接受 userinfo、查询参数或片段；可包含受信任的部署路径前缀。
- `SKILLS_URL_ALLOWLIST`：直接导入 URL 的允许来源，使用逗号分隔的完整 origin，例如 `https://skills.example,https://git.example:8443`。不带值时关闭直接 URL 导入。每项只能是 scheme 与 authority，导入链接不能带凭证、查询参数或片段，路径必须以 `SKILL.md` 结尾。

origin 比较会规范化 scheme、IDNA 主机名大小写、末尾点和默认端口；部署管理员负责维护允许的主机。请求超时为 8 秒（连接阶段 3 秒），服务端不读取代理环境变量，不跟随重定向；响应流最多读取 256 KiB 的 SKILL.md 或 1 MiB 的搜索结果。

## Hub API

Hub 应实现以下无需平台身份凭证的接口：

### 搜索

`GET {SKILLS_HUB_URL}/api/v1/skills/search?q={query}&limit=20`

返回 JSON 数组或包含 `items` / `skills` 数组的对象：

```json
{
  "items": [
    { "id": "catalog-id", "name": "Example", "description": "Short summary" }
  ]
}
```

### 读取

`GET {SKILLS_HUB_URL}/api/v1/skills/{id}`

Hub 的 `id` 会作为单一路径参数 URL 编码。返回：

```json
{
  "id": "catalog-id",
  "name": "Example",
  "content": "---\nname: Example\ndescription: Short summary\n---\n# Example\n"
}
```

正文必须是 UTF-8 且不超过 256 KiB。技能名与描述只从简单的 frontmatter 字段读出；YAML 标签、脚本、命令和其他正文都作为纯文本保留，不会解释或执行。

## ZIP 导入边界

ZIP 请求体上限为 5 MiB、最多 128 个条目、声明展开总量不超过 2 MiB，压缩比不高于 100:1。归档中必须有且仅有一个文件名为 `SKILL.md` 的条目，可位于顶层或一个目录内；服务端不会解压到文件系统，也不会读取其他归档文件。任何 traversal 路径、绝对路径、符号链接、特殊文件、加密成员或超过限制的归档都会被拒绝。
