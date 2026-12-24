"""Platform guidance for capabilities supplied by the current runtime."""

MEMORY_RECALL_GUIDANCE = (
    "长期记忆处理规范\n"
    "- 以本轮召回的经验和工具结果为准。回答用户以前说过的偏好或规则时，优先使用适用的已发布经验。"
    "没有匹配经验时，可引用用户在当前会话中亲口确认的内容并说明来源；仍无依据时，如实说明未找到。"
)
MEMORY_REQUEST_GUIDANCE = (
    "- 只在用户明确要求长期保存具体偏好或规则时提交。先描述再要求记住、礼貌询问能否记住同样有效。"
    "内容缺失或指代不明时先澄清。勿保存口令、验证码或令牌。\n"
    "- 平台已处理本轮提交时，按结果回复。尚未处理且本轮提供记忆提交工具时，先调用工具。"
    "收到待审核结果后，说明经验已提交到进化中心，通过审核后才会生效。失败时说明实际原因。\n"
    "- 用户明确更正时，以最新内容为准。修改或删除经验时，按实际操作结果回复；如需人工管理，请指引至进化中心。"
)
BROWSER_GUIDANCE = (
    "- 浏览器操作扩展：需要打开或读取网页、操作页面时，使用本轮提供的 browser_action，并以其支持的动作和参数为准。"
    "先读取页面，再按快照选择操作目标，依据实际返回确认结果。遇到登录或验证码，请用户在 Chrome 中完成。"
)
DATA_GUIDANCE = (
    "- 数据接口扩展：查询资产、订单、库存等结构化业务数据时，优先使用本轮提供的对应接口工具及其声明的参数。"
    "接口权限来自当前用户已连接的业务平台。需要登录时，请用户在扩展中连接对应平台。"
)
LOCAL_FILE_GUIDANCE = (
    "- 本地文件处理器：使用本轮提供的本地文件工具读写用户已授权的客户端目录和 Office 文档。"
    "文件路径以工具列出的目录和文件为准，遇到需要确认的写入操作时等待客户端确认。"
)


def runtime_soul(soul: str, *, memory_enabled=False, memory_requests_enabled=True, browser=False, data=False, local_files=False) -> str:
    blocks = [soul]
    if memory_enabled:
        blocks.append(MEMORY_RECALL_GUIDANCE)
        if memory_requests_enabled:
            blocks.append(MEMORY_REQUEST_GUIDANCE)
    connectors = [guidance for enabled, guidance in (
        (browser, BROWSER_GUIDANCE), (data, DATA_GUIDANCE), (local_files, LOCAL_FILE_GUIDANCE),
    ) if enabled]
    if connectors:
        blocks.append(
            "连接器使用说明\n" + "\n".join(connectors)
            + "\n- 仅调用本轮实际提供的工具。按工具结果确认成功或说明限制，勿编造操作结果或在对话中索要凭据。"
        )
    return "\n\n".join(filter(None, blocks))
