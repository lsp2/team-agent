# 知识库 HTTP 适配器协议

这是可选外部知识库适配协议。平台内置文档库和 BM25 检索使用 PostgreSQL 与对象存储，其索引、OCR 和权限见[平台知识库实现](implementation.md#知识库-bm25-检索)。外部适配器由服务管理员设置 KB_BASE_URL。适配器在基址后拼接下列路径。配置 KB_API_KEY 时使用 Bearer 认证。JSON 以 UTF-8 编码。条目 ID 允许字母、数字、下划线、短横线，最多 128 个字符。

| 方法与路径 | 请求 | 正常响应 |
| --- | --- | --- |
| GET /health | 无 | {"status":"ok"} |
| GET /bases | 无 | {"items":[{"id":"kb1","name":"资料库"}]} |
| GET /bases/{base_id}/documents | 无 | {"items":[{"id":"d1","name":"说明"}]} |
| POST /bases/{base_id}/documents | {"name":"说明","content":"文本内容"} | {"id":"d1"} |
| DELETE /bases/{base_id}/documents/{document_id} | 无 | 成功后平台返回 204 |
| POST /search | {"query":"检索词","base_ids":["kb1"],"limit":10} | {"hits":[{"document_id":"d1","text":"命中片段","score":0.8}]} |

空 base_ids 表示全局检索，limit 取值 1 至 100。列表和命中条目允许供应商扩展元数据。外部适配器接受文本文档。二进制上传和授权由平台内置文档库提供。此协议使用模拟上游做契约测试，真实外部服务待部署联调。

平台面向受信调用方的路由统一增加 /api/v1/knowledge 前缀。平台调用凭证与上游凭证独立。上游鉴权拒绝、非成功响应和格式错误返回 502；超时返回 504；未配置地址或平台令牌返回 503。调用方可用 X-Request-Id 对应请求。
