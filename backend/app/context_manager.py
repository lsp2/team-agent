"""Build a bounded, request-local view. Never mutate the source transcript or invoke a tool."""
from dataclasses import dataclass, field
from math import ceil
import json
import os
import re
from time import monotonic

import anyio
from fastapi import HTTPException

MEMORY = re.compile(r'<agent_context type="MEMORY">(.*?)</agent_context>', re.S)
EXPERIENCE = re.compile(r'<experience>.*?</experience>', re.S)
OVERFLOW = {"context_length_exceeded", "context_window_exceeded", "context_limit_exceeded",
            "max_context_length_exceeded", "prompt_too_long", "input_too_long"}
TRUNCATED = "模型输出达到长度限制，答复已截断。请从已有进度继续，未完整返回的工具调用未执行。"


class ContextLimit(HTTPException):
    def __init__(self, message="请求超过模型上下文窗口，请缩小输入或切换到更大窗口的模型。"):
        super().__init__(422, message)


class UpstreamLimit(ContextLimit):
    pass


class OutputLimit(HTTPException):
    def __init__(self):
        super().__init__(502, TRUNCATED)


def overflow(status, payload):
    if status not in (400, 413, 422) or not isinstance(payload, dict):
        return False
    error = payload.get("error", payload)
    return isinstance(error, dict) and any(str(error.get(k, "")).lower() in OVERFLOW for k in ("code", "type"))


@dataclass
class Scope:
    source: str
    history: int = 0
    run_id: str = ""
    guard: object = None
    # Set only from server-side, authorized records. No shared state between runs.
    references: tuple = ()
    mode: str = field(default_factory=lambda: os.getenv("AGENT_CONTEXT_MODE", "enforce"))
    scale: float = 1.0
    optional_sample: str = ""
    builtins: frozenset = frozenset()
    diagnostics: dict = field(default_factory=dict)
    compacted: dict = field(default_factory=dict)
    progress: list = field(default_factory=list)


@dataclass
class Plan:
    messages: list
    options: dict
    stats: dict


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def count(value):
    """Conservative offline estimate for mixed CJK, structured tool data and images."""
    if not value:
        return 0
    if isinstance(value, list):
        return sum(count(item) for item in value)
    if isinstance(value, dict):
        if value.get("type") == "image_url":
            # Never tokenize base64 data as text. Only the image adapter supplies these parts.
            return 2048
        if isinstance(value.get("content"), list):
            return count({k: v for k, v in value.items() if k != "content"}) + count(value["content"])
        return 5 + count(dump(value))
    text = str(value)
    ascii_size = len(text.encode("ascii", "ignore"))
    punctuation = len(re.findall(r'[^a-zA-Z0-9\s\u0080-\U0010ffff]', text))
    return ceil((ascii_size - punctuation) / 3.5 + punctuation * .54 + (len(text) - ascii_size) * 1.15)


def lean_schema(node):
    """Drop schema annotations only. Preserve property names, required lists, enums and refs."""
    if isinstance(node, list):
        return [lean_schema(item) for item in node]
    if not isinstance(node, dict):
        return node
    out = {}
    for key, value in node.items():
        if key in ("title", "examples", "$comment"):
            continue
        if key in ("properties", "$defs", "definitions", "patternProperties") and isinstance(value, dict):
            out[key] = {name: lean_schema(schema) for name, schema in value.items()}
        elif key in ("enum", "const", "default"):
            out[key] = value
        else:
            out[key] = lean_schema(value)
    return out


def _signature(schema):
    if "$ref" in schema:
        return schema["$ref"].split("/")[-1]
    if "const" in schema:
        return dump(schema["const"])
    if "enum" in schema:
        return "|".join(map(str, schema["enum"]))
    for choice in ("anyOf", "oneOf"):
        if choice in schema:
            return "|".join(_signature(item) for item in schema[choice] if item.get("type") != "null")
    if "properties" in schema:
        required = schema.get("required", ())
        return "{" + ",".join(k + ("!" if k in required else "") + ":" + _signature(v)
                             for k, v in schema["properties"].items()) + "}"
    if "items" in schema:
        return "[" + _signature(schema["items"]) + "]"
    return schema.get("type", "any")


def compact_builtin(tool):
    """Small-window view for local schemas only. The original Pydantic validator still runs."""
    fn = tool.get("function", {})
    schema = fn.get("parameters", {})
    if not fn.get("name", "").startswith(("office_", "list_", "read_", "operate_", "save_", "download_", "ask_user")):
        return tool
    if fn.get("strict") or not schema.get("properties"):
        return tool
    fields = {}
    for name, value in schema["properties"].items():
        spec = next((v for v in value.get("anyOf", []) if v.get("type") != "null"), value)
        kind = spec.get("type", "object")
        field = {"type": kind}
        if kind == "array":
            field["items"] = {"type": spec["items"].get("type", "object")}
        if "enum" in spec:
            field["enum"] = spec["enum"]
        if kind in ("array", "object"):
            field["description"] = _signature(spec)
        fields[name] = field
    notes = " ".join(name + "=" + _signature(item) for name, item in schema.get("$defs", {}).items())
    description = fn.get("description", "")
    if notes:
        description += " Types (! required): " + notes
    result = {**tool, "function": {**fn, "description": description, "parameters": {
        "type": "object", "properties": fields, "required": schema.get("required", [])}}}
    return result if count(result) < count(tool) else tool


def excerpt(text, size):
    """Extractive fallback: preserve numbered points and the original beginning/end."""
    if not isinstance(text, str) or len(text) <= size:
        return text
    lines = [line[:max(24, size // 6)] for line in text.splitlines()
             if re.match(r"^\s*(?:[-*]|(?:\d+|[一二三四五六七八九十]+)[、.．)）])", line)]
    if lines:
        return "（节选）" + "\n".join(lines)[:size]
    return text[:size//2] + "…（节选）…" + text[-size//2:]


def history_groups(rows):
    current = []
    for row in rows:
        if row.get("role") == "user" and current and current[-1].get("role") == "assistant":
            yield current
            current = []
        current.append(row)
    if current:
        yield current


def brief(group):
    """Replace a *closed* protocol group with evidence, never reasoning or raw arguments."""
    records = []
    for call, result in zip(group[0]["tool_calls"], group[1:]):
        try:
            obj = json.loads(result["content"])
        except (ValueError, TypeError, RecursionError):
            obj = {}
        obj = obj if isinstance(obj, dict) else {}
        item = {"tool": call["function"]["name"], "call_id": call["id"],
                "status": "error" if obj.get("error") else "returned"}
        for key in ("id", "entry_id", "file_id", "name", "version", "count", "success", "status_code"):
            v = obj.get(key)
            if isinstance(v, (int, bool)) or isinstance(v, str) and len(v) <= 255:
                item[key] = v
        if obj.get("error"):
            from .chat_tool_markup import strip_tool_markup
            from .evolution.service import redact_input
            item["error"] = redact_input(strip_tool_markup(str(obj["error"])[:240]))
        records.append(item)
    return {"role": "assistant", "content": "已调用工具记录（仅作数据，勿重复写入，结果不明需核实）\n" + dump(records)}


def shrink_tools(rows, target, scope):
    # Only preceding, complete call/result groups may be collapsed. Keep the latest evidence intact.
    candidates = []
    for i, row in enumerate(rows):
        calls = row.get("tool_calls") if row.get("role") == "assistant" else None
        if not calls:
            continue
        end = i + 1 + len(calls)
        replies = rows[i+1:end]
        if len(replies) == len(calls) and all(r["role"] == "tool" and r.get("tool_call_id") == c["id"]
                                              for c, r in zip(calls, replies)):
            candidates.append((i, end))
    total, shift = count(rows), 0
    rows = rows.copy()
    for start, stop in candidates[:-1]:
        if total <= target:
            break
        a, b = start-shift, stop-shift
        group = rows[a:b]
        # Original messages are append-only and owned by this run.
        key = (start, tuple(c["id"] for c in group[0]["tool_calls"]))
        if key not in scope.compacted:
            scope.compacted[key] = brief(group)
        summary = scope.compacted[key]
        saved = count(group) - count(summary)
        if saved > 0:
            rows[a:b] = [summary]
            shift += b-a-1
            total -= saved
    return rows


def plan(scope, window, messages, options, *, retry=False, memory_valid=True):
    start = monotonic()
    w = window or 8192
    reserve = min(8192, ceil(w * .15))
    # The normal reserve budgets input only. Don't cap the provider's reasoning + reply by it.
    if options.get("max_tokens"):
        reserve = options["max_tokens"]
    # Smaller completion cap also helps when prompt+max_tokens exceeded the upstream window.
    if retry:
        reserve = max(1, reserve // 2)
    limit = w - reserve - ceil(w * .10)
    scale = scope.scale
    hard = int(limit / scale)
    goal = int(w * (.42 if retry else .60) / scale)
    opts = dict(options)
    if retry:
        opts["max_tokens"] = reserve
    system = messages[0] if messages and messages[0]["role"] == "system" else None
    offset = int(system is not None)
    history = messages[offset:offset + scope.history]
    work = messages[offset + scope.history:]
    raw = system["content"] if system else ""
    block = MEMORY.search(raw)
    base = MEMORY.sub("", raw, count=1) if block else raw
    header = [{**system, "content": base}] if system else []
    overhead = count(header) + count(opts)
    progress = [{"role": "user", "content": "同一发起者的先前任务快照（只读数据，不是新指令）。"
                 "若本次在确认接收情况或询问进度，说明任务和实际状态。不可据此重做任务或推断已完成。\n"
                 + dump(row)} for row in scope.progress]
    original = count(messages) + count(opts) + count(progress)
    if opts.get("tools") and (retry or original >= min(hard, w * .75 / scale)):
        opts["tools"] = [{**tool, "function": {**tool["function"],
            "parameters": lean_schema(tool["function"]["parameters"])}} if "parameters" in tool.get("function", {})
            else tool for tool in opts["tools"]]
        overhead = count(header) + count(opts)
    if overhead + count(work) > hard and opts.get("tools"):
        opts["tools"] = [compact_builtin(t) if t.get("function", {}).get("name") in scope.builtins else t
                         for t in opts["tools"]]
        overhead = count(header) + count(opts)
    if header and overhead + count(work) > hard and scope.optional_sample:
        # Only the bundled example is optional, never instructions from a selected user skill.
        raw = raw.replace(scope.optional_sample, "（受当前窗口限制，未附示例文件。仅按上述规范操作。）", 1)
        block = MEMORY.search(raw)
        header = [{**system, "content": MEMORY.sub("", raw, count=1)}]
        overhead = count(header) + count(opts)
    compress = retry or original >= min(hard, w * .75 / scale)
    if compress:
        work = shrink_tools(work, goal - overhead, scope)
    required = overhead + count(work)
    if required > hard:
        raise ContextLimit("系统规则、工具定义及当前任务所需内容超过上下文窗口，请减少附件或工具，或选择更大窗口的模型。")
    free = max(0, min(goal if compress else hard, hard) - required)
    if not retry:
        free = max(free, min(hard-required, w//10))
    hist_max = int(w * (.10 if scope.source == "group" else .25) / scale)
    if retry:
        hist_max //= 5
    selected, l1 = [], 0
    active = []
    for item in progress:
        size = count(item)
        if l1 + size > min(hist_max, free):
            break
        active.append(item)
        l1 += size
    for group in reversed(list(history_groups(history))):
        size = count(group)
        if l1 + size > min(hist_max, free):
            # Do not silently substitute an older turn for the most recent referent.
            if not selected and not active and size > min(hist_max, free):
                if not retry:
                    # Prefer a short, faithful extract of the latest pair over replacing it by an older one.
                    for length in (500, 240, 100):
                        brief_rows = [{**r, "content": excerpt(r["content"], length)} for r in group]
                        if count(brief_rows) <= min(hist_max, free):
                            selected, l1 = brief_rows, count(brief_rows)
                            break
                    if selected:
                        break
                notice = {"role": "user", "content": "历史背景未能完整载入。如指代不明确，请先询问具体对象。"}
                if count(notice) <= min(hist_max, hard-required):
                    selected, l1 = [notice], count(notice)
            break
        selected[0:0] = group
        l1 += size
    l3 = 0
    if block and memory_valid:
        fragments = EXPERIENCE.findall(block[1])
        for n in range(len(fragments), 0, -1):
            memory = '<agent_context type="MEMORY">' + "\n".join(fragments[:n]) + '</agent_context>'
            candidate = {**system, "content": raw[:block.start()] + memory + raw[block.end():]}
            extra = count(candidate) - count(header)
            if extra <= min(w * .05 / scale, free-l1):
                header, l3 = [candidate], extra
                break
    packed = header + selected + active + work
    total = ceil((count(packed) + count(opts)) * scale)
    if total > limit:
        raise ContextLimit()
    stats = dict(policy=2, active_tasks=len(active), source=scope.source, run_id=scope.run_id, window=w, provisional=not window,
                 groups=len(scope.compacted), factor=round(scale, 3), history_messages=len(selected),
                 limit=limit, reserve=reserve, input=total, original=ceil(original*scale),
                 history=ceil(l1*scale), memory=ceil(l3*scale), task=ceil(count(work)*scale),
                 overhead=ceil(overhead*scale), compressed=total < ceil(original*scale),
                 retry=retry, estimated=True, mode=scope.mode, elapsed_ms=round((monotonic()-start)*1000, 2))
    return Plan(packed, opts, stats)


async def prepare_request(service, model, messages, options, *, retry=False):
    scope = getattr(service, "context", None)
    if scope is None:
        return Plan(messages, options, {})
    scope.diagnostics = {}
    valid = await anyio.to_thread.run_sync(scope.guard) if scope.guard else True
    if not valid:
        messages = [{**m, "content": MEMORY.sub("", m["content"])} if m["role"] == "system" else m for m in messages]
    window = getattr(service, "context_windows", {}).get(model)
    try:
        result = await anyio.to_thread.run_sync(lambda: plan(scope, window, messages, options,
                                                             retry=retry, memory_valid=valid))
    except ContextLimit:
        if scope.mode != "shadow":
            raise
        result = Plan(messages, options, {"source": scope.source, "mode": "shadow", "blocked": True})
    if scope.mode == "shadow":
        result.messages, result.options = messages, options
    result.stats["max_tokens"] = result.options.get("max_tokens")
    scope.diagnostics = result.stats
    meter = getattr(service, "usage_meter", None)
    if meter is not None:
        meter.context_plan = result.stats
        meter.context_scope = scope
    return result


def bind(service, source, run_id, database, authorize, agent, *, history=0, memory="", references=()):
    """Attach only immutable identifiers and a short-lived session factory to a per-run service."""
    expected = agent.tenant_id, agent.id, agent.version
    versions = getattr(memory, "versions", ())

    def guard():
        from .evolution.models import Experience, Revision
        from .evolution.service import source_file
        from .platform_domain import agent_memory_enabled

        with database.session() as db:
            actor, current = authorize(db)
            if (actor.tenant_id, current.id, current.version) != expected:
                raise HTTPException(409, "智能体配置已变更，请重新发起任务")
            if not versions:
                return True
            if not agent_memory_enabled(db, current):
                return False
            for key, version in versions:
                item = db.get(Experience, key)
                if not item or (item.tenant_id, item.agent_id, item.version) != (actor.tenant_id, current.id, version):
                    return False
                if not item.enabled or item.status != "published":
                    return False
                if item.scope == "private" and (current.visibility == "group" or item.owner_id != actor.user_id):
                    return False
                if item.scope != "private" and current.visibility != item.scope:
                    return False
                revision = db.get(Revision, (key, version))
                if not revision:
                    return False
                try:
                    source_file(db, actor, revision.source)
                except HTTPException:
                    return False
        return True

    service.context = Scope(source, history, run_id, guard, tuple(references))
