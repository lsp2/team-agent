"""Bounded display copies. Never feed trace redactions back to the executing tool."""
import json
import re

_SECRET = re.compile(
    r"password|passwd|passphrase|secret|api[_-]?key|authorization|cookie|(?:access|refresh|id)?[_-]?token|"
    r"client[_-]?key|credential|private[_-]?key|session[_-]?id|signature|验证码|密码|口令", re.I)
_INLINE = re.compile(r"""(?i)(["']?(?:password|passwd|api[_-]?key|token|authorization|cookie|secret|密码)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\r\n,;}]+)""")
_URL = re.compile(r"""(https?://)(?:[^/\s@]+@)?([^?#\s"']+)(?:[?#][^\s"']*)?""", re.I)
_AUTH = re.compile(r"(?i)\b(?:bearer|basic)\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bsk-[\w-]{12,}")
_MASK = "[已隐藏]"


def redact_text(value):
    text = _URL.sub(r"\1\2", str(value))
    return _INLINE.sub(lambda m: m[1] + _MASK, _AUTH.sub(_MASK, text))


def diagnostic(value):
    text = re.sub(r"(?:/[\w.-]+){2,}|[A-Za-z]:\\[^\r\n ]+", "[路径]", redact_text(value))
    return " ".join(text.split())[:360]


def _clean(value, depth=0):
    if depth >= 10:
        return "[层级已截断]"
    if isinstance(value, dict):
        return {redact_text(k): _MASK if _SECRET.search(str(k)) or k in ("stdin", "headers", "copied")
                else _clean(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return [_clean(item, depth + 1) for item in value]
    if isinstance(value, str):
        # Some MCP adapters return structured results inside a JSON string.
        if value.lstrip().startswith(("{", "[")):
            try:
                return _clean(json.loads(value), depth + 1)
            except (ValueError, RecursionError):
                pass
        return redact_text(value)
    return value


class TracePreview:
    def __init__(self):
        self.remaining = 64 * 1024

    def preview(self, raw):
        if self.remaining <= 0:
            return {"已截断": True, "原因": "本轮工具详情已达展示上限"}
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except (ValueError, RecursionError) as exc:
                position = getattr(exc, "pos", None)
                return {"格式错误": f"JSON 字符位置 {position + 1}" if position is not None else "参数无法解析"}
        data = _clean(raw)
        try:
            text = json.dumps(data, ensure_ascii=False, allow_nan=False)
            text.encode("utf-8")
        except (ValueError, TypeError):
            return {"格式错误": "无法展示该数据"}
        limit = min(4096, self.remaining)
        self.remaining -= min(len(text), limit)
        return data if len(text) <= limit else {"预览": text[:limit], "已截断": True}


def browser_preview(result):
    # Never persist the DOM, form values, clipboard or navigated URL.
    data = {key: result[key] for key in ("outcome", "name") if key in result}
    if "tabs" in result:
        data["tabs"] = [{"id": t["id"], "title": t["title"]} for t in result["tabs"] or []]
    if page := result.get("page"):
        data["page"] = {key: page[key] for key in ("id", "title", "ready_state", "scroll") if key in page}
        data["page"]["target_count"] = len(page.get("targets") or [])
    if "copied" in result:
        data["copied_length"] = len(result["copied"] or "")
    return data
