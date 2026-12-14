# 个人技能库与 SkillHub

- 个人库支持 URL 导入和 ZIP、Markdown 上传。非内置技能可删除。拥有共享权限的成员可把自己的技能共享到 SkillHub。
- SkillHub 展示当前租户的共享技能。共享会生成独立的团队记录；添加到个人库也会保存独立副本。添加成功后，团队发布区在技能名前显示勾选图标，个人库显示「来自 SkillHub」。这类个人副本不能再次共享。发布前检查同租户是否已有同名技能，忽略首尾空格与大小写。
- 创建者或具有「管理 SkillHub 技能」权限的角色可删除团队技能。删除技能会解除引用该条记录的智能体绑定，其他独立副本仍可使用。
- 智能体可选择个人库里的技能与 SkillHub 的共享技能。团队版正式发布时，非内置的个人技能会共享并替换为对应的团队技能，审核期间不会提前共享。已有的团队技能和内置技能可直接绑定。从 SkillHub 添加的个人副本会改绑原共享记录，原共享记录已删除时需要替换此技能才能发布。

## 兼容接口

以下接口用于现有的自部署 Skills Hub 集成。工作台 SkillHub 页签使用平台数据库中的租户共享技能。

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
