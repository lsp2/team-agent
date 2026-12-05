import re


TOOL_MARKUP = re.compile(r"</?\|{1,2}DSML", re.IGNORECASE)
_TOOL_PREFIXES = tuple(
    opener + pipes + "dsml"
    for opener in ("<", "</")
    for pipes in ("|", "||")
)
_PREFIX_LENGTH = max(map(len, _TOOL_PREFIXES)) - 1
BLOCKED_TOOL_NOTE = "模型输出了无效的工具调用格式，其中的操作没有执行。"


def tool_markup_start(text: str) -> int | None:
    match = TOOL_MARKUP.search(text.replace("｜", "|"))
    return match.start() if match else None


def strip_tool_markup(text: str) -> str:
    start = tool_markup_start(text)
    return text if start is None else text[:start].rstrip()


class ToolMarkupFilter:
    """Hold a possible split marker before sending any model text to the client."""

    def __init__(self):
        self._pending = ""
        self.blocked = False

    def feed(self, chunk: str) -> str:
        if self.blocked:
            return ""
        text = self._pending + chunk
        self._pending = ""
        start = tool_markup_start(text)
        if start is not None:
            self.blocked = True
            return text[:start]
        tail = text[-_PREFIX_LENGTH:].replace("｜", "|").lower()
        for length in range(len(tail), 0, -1):
            if any(prefix.startswith(tail[-length:]) for prefix in _TOOL_PREFIXES):
                self._pending = text[-length:]
                return text[:-length]
        return text

    def finish(self) -> str:
        pending, self._pending = self._pending, ""
        if "|" in pending or "｜" in pending:
            self.blocked = True
            return ""
        return pending
