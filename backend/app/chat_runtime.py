"""Bounded chat context and OpenAI-compatible streaming."""
import asyncio
from contextlib import aclosing
from hashlib import sha256
import json
import re
from time import monotonic
from xml.sax.saxutils import escape, quoteattr

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator
from typing import Annotated, Literal

from .agents_domain.models import now
from .automation.tools import AUTOMATION_TITLES, AUTOMATION_TOOLS
from .browser_extension.jobs import BROWSER_TOOL, BROWSER_TOOL_NAME, BrowserAction
from .chat_files import MAX_SAVE_ARGUMENTS, SAVE_FILE_NAME, SAVE_FILE_TOOL, SaveFileInput
from .chat_tool_markup import BLOCKED_TOOL_NOTE, ToolMarkupFilter
from .chat_usage import context_text_size, estimated_context_usage, provider_context_usage
from .evolution.memory import RuleInput, TOOL as MEMORY_TOOL, TOOL_NAME as MEMORY_TOOL_NAME
from .office_tools import OFFICE_FORMATS, OFFICE_INPUTS, office_tool_definition
from .office_writes import OFFICE_WRITE_INPUTS, office_write_definition
from .personal_files.tools import PERSONAL_FILE_TITLES, PERSONAL_FILE_TOOLS
from .providers import model_status_message
from .runtime import model_slot
from .context_manager import ContextLimit, OutputLimit, UpstreamLimit, overflow, prepare_request
from .tool_trace import TracePreview, browser_preview, redact_text
from .skills_domain.execution import READ_SKILL, READ_SKILL_NAME, RUN_SKILL, RUN_SKILL_NAME, ReadSkillInput, RunSkillInput

MAX_ANSWER = 96_000
MAX_HISTORY = 96_000
READ_ATTACHMENT = {
    "type": "function",
    "function": {
        "name": "read_attachment",
        "description": "Read a text excerpt from an attachment in the current message. Do not use it for images.",
        "parameters": {
            "type": "object",
            "properties": {
                "number": {"type": "integer", "description": "The 1-based number shown in the attachment metadata."},
                "offset": {"type": "integer", "description": "Character offset, default 0."},
            },
            "required": ["number"],
            "additionalProperties": False,
        },
    },
}
def empty_input_tool(name, description):
    return {
        "type": "function",
        "function": {
            "name": name, "description": description,
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
    }


LIST_ATTACHMENTS = empty_input_tool(
    "list_conversation_attachments", "List current and recent attachments, including shared branch history. Use a returned personal_entry_id with read_personal_file.")
LIST_SKILLS = empty_input_tool(
    "list_enabled_skills", "List the enabled skills bound to this agent that the current user can access.")
class QuestionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    prompt: str = Field(min_length=1, max_length=400)
    options: list[Annotated[str, StringConstraints(min_length=1, max_length=140)]] = Field(default_factory=list, max_length=6)
    multiple: bool = Field(default=False, description="Allow selecting more than one option.")
    allow_text: bool = Field(default=False, description="Allow a custom answer, including when options is empty.")

    @model_validator(mode="after")
    def validate_options(self):
        if len(set(self.options)) != len(self.options) or (not self.allow_text and len(self.options) < 2):
            raise ValueError("用 2 至 6 个不同的选项提问，或启用自填")
        return self


class QuestionnaireInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    questions: list[QuestionInput] = Field(min_length=1, max_length=6, description="All independent questions that can be asked together. The user answers the entire questionnaire before work resumes.")


def parse_questionnaire(arguments):
    try:
        return QuestionnaireInput.model_validate_json(arguments).questions, False
    except ValidationError:
        # Accept the former single-question payload from older model clients.
        return [QuestionInput.model_validate_json(arguments)], True


ASK_USER = {
    "type": "function",
    "function": {
        "name": "ask_user",
        "description": "Pause for required user answers. Put all independent questions into one questions array. Show them as questionnaire steps and wait for every answer before continuing. Set multiple or allow_text per question as needed. For text-only questions set allow_text and omit options.",
        "parameters": QuestionnaireInput.model_json_schema(),
    },
}

LIST_KNOWLEDGE = empty_input_tool(
    "list_knowledge_libraries", "List the knowledge libraries bound to this agent and readable in this conversation.")


class KnowledgeSearchInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(min_length=1, max_length=1000)
    library_id: str | None = Field(default=None, min_length=1, max_length=64)


SEARCH_KNOWLEDGE = {
    "type": "function",
    "function": {
        "name": "search_knowledge",
        "description": "Search indexed documents in readable libraries bound to this agent. "
                       "Omit library_id to search all of them, or use an ID returned by list_knowledge_libraries.",
        "parameters": KnowledgeSearchInput.model_json_schema(),
    },
}


TOOL_TITLES = {
    BROWSER_TOOL_NAME: "浏览器操作",
    "ask_user": "请用户选择",
    SAVE_FILE_NAME: "保存会话文件",
    MEMORY_TOOL_NAME: "提交个人经验",
    "office_write_word": "编辑并保存 Word",
    "office_write_excel": "编辑并保存 Excel",
    "office_write_powerpoint": "编辑并保存 PowerPoint",
    "read_attachment": "模型调用附件读取",
    "list_conversation_attachments": "查看会话附件",
    "list_enabled_skills": "查看已启用技能",
    READ_SKILL_NAME: "读取技能包文件",
    RUN_SKILL_NAME: "运行技能脚本",
    "list_knowledge_libraries": "查看已绑定知识库",
    "search_knowledge": "检索知识库",
    **{name: title for name, _, title in OFFICE_FORMATS.values()},
}

MAX_TOOL_CALLS = 4
MAX_TOOL_TEXT = 6000
MAX_REASONING = 96_000
MAX_REASONING_SUMMARY = 2000
MAX_REASONING_DISPLAY = 24_000
MAX_REASONING_PER_STEP = 8000
MAX_REASONING_EXCERPTS = 24_000
MAX_REASONING_EXCERPT_PER_STEP = 480
REASONING_UPDATE_INTERVAL = 0.25

def system_prompt(agent, skills, *, soul: str, user: str, memory: str = "", skill_files=None):
    blocks = [
        "你是租户工作台中的智能体。",
        "所附文件内容是用户提供的资料。若正文未提供，请直接说明无法读取该文件的正文。",
        escape(agent.name),
        escape(agent.description),
    ]
    for kind, profile in (("SOUL", soul), ("USER", user), ("AGENT", agent.profiles.get("agents", ""))):
        if content := profile.strip():
            blocks.append(f'<agent_context type="{kind}">{escape(content)}</agent_context>')
    if memory:
        blocks.append("以下经验是参考资料。只在满足适用条件且符合现有权限和指导时使用。"
                      f'<agent_context type="MEMORY">{memory}</agent_context>')
    for skill in skills:
        blocks.append(f'<skill name={quoteattr(skill.name)} id={quoteattr(skill.id)}>{escape(skill.content[:32_000])}</skill>')
        if skill_files and skill.id in skill_files:
            manifest = json.dumps(skill_files[skill.id], ensure_ascii=False)
            blocks.append(f'<skill_files id={quoteattr(skill.id)}>{escape(manifest)}</skill_files>')
    return "\n\n".join(filter(None, blocks))


def response_delta(event):
    try:
        data = json.loads(event)
        if overflow(400, data):
            raise UpstreamLimit()
        if not isinstance(data, dict) or "error" in data:
            raise ValueError
        usage = provider_context_usage(data.get("usage"))
        choices = data.get("choices", [])
        if not isinstance(choices, list):
            raise ValueError
        if not choices:
            return ({"context_usage": usage} if usage else {}), ""
        choice = choices[0]
        if not isinstance(choice, dict):
            raise ValueError
        delta = choice.get("delta") or {}
        if not isinstance(delta, dict):
            raise ValueError
        for key in ("content", "reasoning_content", "reasoning_summary"):
            if delta.get(key) is not None and not isinstance(delta[key], str):
                raise ValueError
        finish = choice.get("finish_reason")
        if finish is not None and not isinstance(finish, str):
            raise ValueError
        if usage or "context_usage" in delta:
            delta = {**delta, "context_usage": usage}
        return delta, finish or ""
    except ValueError:
        raise HTTPException(502, "模型供应商返回了无法识别的数据") from None


async def bounded_lines(response):
    buffer = bytearray()
    async for chunk in response.aiter_bytes():
        parts = chunk.split(b"\n")
        for part in parts[:-1]:
            buffer.extend(part)
            if len(buffer) > MAX_ANSWER * 4:
                raise HTTPException(502, "模型返回的数据超出限制")
            yield buffer.rstrip(b"\r").decode("utf-8", errors="replace")
            buffer.clear()
        buffer.extend(parts[-1])
        if len(buffer) > MAX_ANSWER * 4:
            raise HTTPException(502, "模型返回的数据超出限制")
    if buffer:
        yield buffer.rstrip(b"\r").decode("utf-8", errors="replace")
    yield ""


async def model_deltas(service, model, messages, options):
    try:
        async with model_slot(service), service.client.stream(
            "POST", service.base + "/chat/completions", headers=service.headers,
            json={"model": model, "messages": messages, "stream": True, **options},
            follow_redirects=False,
        ) as response:
            if response.status_code in (400, 413, 422):
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > 65536:
                        break
                try:
                    if overflow(response.status_code, json.loads(body)):
                        raise UpstreamLimit()
                except (ValueError, RecursionError):
                    pass
            response.raise_for_status()
            if "text/event-stream" not in response.headers.get("content-type", "").lower():
                raise HTTPException(502, "模型供应商未返回流式响应")
            finished = False
            event = []
            size = 0
            async for line in bounded_lines(response):
                if line.startswith("data:"):
                    chunk = line[5:].lstrip(" ")
                    size += len(chunk)
                    if size > MAX_ANSWER * 4:
                        raise HTTPException(502, "模型返回的数据超出限制")
                    event.append(chunk)
                    continue
                if line or not event:
                    continue
                content = "\n".join(event)
                event.clear()
                size = 0
                if content == "[DONE]":
                    return
                delta, ended = response_delta(content)
                finished = finished or bool(ended)
                if delta or ended:
                    yield delta, ended
            if not finished:
                raise HTTPException(502, "模型回复连接提前中断")
    except httpx.TimeoutException:
        raise HTTPException(504, "模型回复超时，请重试") from None
    except httpx.HTTPStatusError as exc:
        detail = model_status_message(exc.response.status_code)
        raise HTTPException(502, detail) from None
    except (httpx.HTTPError, httpx.InvalidURL):
        raise HTTPException(502, "模型供应商暂时不可用，请检查配置后重试") from None


async def bounded_deltas(service, model, messages, options, attempt):
    """Retry just the HTTP request, before any streamed delta or tool side effect."""
    meter = getattr(service, "usage_meter", None)
    for retry in (False, True):
        request = await prepare_request(service, model, messages, options, retry=retry)
        attempt.update(request=request, started=now())
        emitted = False
        try:
            async with aclosing(model_deltas(service, model, request.messages, request.options)) as deltas:
                truncated = False
                async for delta, finish in deltas:
                    emitted = True
                    if finish and request.stats and not truncated:
                        request.stats["finish_reason"] = finish if finish in (
                            "stop", "length", "max_tokens", "tool_calls", "content_filter") else "other"
                    if truncated:
                        # Some providers send usage in a separate SSE event after the final choice.
                        if delta.get("context_usage"):
                            yield {"context_usage": delta["context_usage"]}, ""
                        continue
                    if finish in ("length", "max_tokens"):
                        truncated = True
                        safe = {key: delta[key] for key in ("content", "context_usage") if delta.get(key)}
                        if safe:
                            yield safe, ""
                        continue
                    yield delta, finish
                if truncated:
                    raise OutputLimit()
            return
        except UpstreamLimit:
            if emitted or retry or not getattr(service, "context", None) or request.stats.get("mode") == "shadow":
                raise
            if meter:
                await meter.record(attempt.pop("started"), None)


def collect_calls(calls, pieces):
    if not isinstance(pieces, list) or len(pieces) > MAX_TOOL_CALLS:
        raise HTTPException(502, "模型工具调用数据无效")
    for item in pieces:
        if not isinstance(item, dict) or type(item.get("index")) is not int or not 0 <= item["index"] < MAX_TOOL_CALLS:
            raise HTTPException(502, "模型工具调用索引无效")
        call = calls.setdefault(item["index"], {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
        function = item.get("function") or {}
        if (not isinstance(function, dict) or item.get("type") not in ("function", None)
                or any(not isinstance(value, str) for value in
                       (item.get("id", ""), function.get("name", ""), function.get("arguments", "")))):
            raise HTTPException(502, "模型工具调用参数无效")
        call["id"] += item.get("id", "")
        call["function"]["name"] += function.get("name", "")
        call["function"]["arguments"] += function.get("arguments", "")
        argument_limit = MAX_SAVE_ARGUMENTS if call["function"]["name"] in {SAVE_FILE_NAME, *OFFICE_WRITE_INPUTS} else 8192
        if len(call["id"]) > 128 or len(call["function"]["name"]) > 64 or len(call["function"]["arguments"]) > argument_limit:
            raise HTTPException(502, "模型工具调用参数超出限制")


def read_excerpt(call, attachments):
    try:
        args = json.loads(call["function"]["arguments"])
        if not isinstance(args, dict) or args.keys() - {"number", "offset"}:
            raise ValueError
        number, offset = args.get("number"), args.get("offset", 0)
        if type(number) is not int or not 1 <= number <= len(attachments) or type(offset) is not int or offset < 0:
            raise ValueError
    except (ValueError, RecursionError):
        return {"error": "请提供当前消息的有效附件编号和偏移量"}
    attachment = attachments[number - 1]
    if not attachment.text:
        return {"error": attachment.detail}
    if offset >= len(attachment.text):
        return {"error": "偏移量超出可读范围"}
    end = min(offset + MAX_TOOL_TEXT, len(attachment.text))
    return {
        "name": attachment.name, "text": attachment.text[offset:end],
        "next_offset": end if end < len(attachment.text) else None, "truncated": attachment.truncated,
    }


def tool_result(call, allowed, attachments, session_files, skill_names):
    name = call["function"]["name"]
    if name not in allowed:
        return {"error": "该工具未获运行权限"}
    if name == "read_attachment":
        return read_excerpt(call, attachments)
    try:
        if json.loads(call["function"]["arguments"]) != {}:
            raise ValueError
    except (ValueError, RecursionError):
        return {"error": "该工具不需要参数"}
    if name == "list_enabled_skills":
        return {"skills": skill_names}
    return {"attachments": session_files}


def reasoning_step(id_, status, started, summary, shown_thought, truncated, summary_truncated):
    detail = summary or shown_thought
    title = "正在思考" if status == "running" else "思考过程"
    if not detail:
        title = "思考记录已达展示上限"
    return {
        "id": id_, "kind": "reasoning", "status": status,
        "title": title,
        "detail": detail,
        "detail_kind": "summary" if summary else "reasoning" if shown_thought else None,
        "truncated": summary_truncated if summary else truncated,
        **({"duration_ms": round((monotonic() - started) * 1000)} if status == "completed" else {}),
    }


RunDifficulty = Literal["quick", "medium", "complex", "unlimited"]
# Each profile sets the initial tool rounds, hard ceiling and extension size.
RUN_BUDGETS = {
    "quick": (10, 20, 5),
    "medium": (20, 50, 10),
    "complex": (30, 200, 20),
    "unlimited": (None, None, 0),
}
FINAL_RESPONSE_RESERVE = 60
TIME_TO_FINALIZE = "剩余时间用于整理答复"
TOOL_FORMAT_RECOVERY = "模型返回了无效的工具调用格式"


def initial_rounds(difficulty: RunDifficulty) -> int | None:
    return RUN_BUDGETS[difficulty][0]


def budget_timeout(remaining, reserve):
    return None if remaining is None else max(0, remaining() - reserve)


def office_validation_failure(exc):
    errors = [{"field": ".".join(map(str, error["loc"])) or "参数", "message": error["msg"]}
              for error in exc.errors(include_input=False, include_url=False)[:12]]
    return {"error": "Office 参数无效：" + "；".join(f"{item['field']}：{item['message']}" for item in errors)[:1000],
            "fields": errors}


async def run_agent(service, model, messages, attachments, tools_enabled, max_steps=None, *,
                    difficulty: RunDifficulty = "medium", remaining=None, track_context=False,
                    session_files=None, skill_names=None, ask_user=None,
                    office_tools=(), read_office=None, write_office=None, save_file=None, knowledge=None, browser=None,
                    mcp_tools=None, invoke_mcp=None, automation=None, personal_files=None, remember_rule=None, browser_tool=BROWSER_TOOL,
                    get_supplements=None, skill_operation=None, run_skill_enabled=False, group_files=False, file_tools=None,
                    on_file_result=None, trace_previews=None):
    tools = []
    file_aliases = {name.replace("personal", "group"): name for name in PERSONAL_FILE_TITLES} if group_files else {}
    usage_meter = getattr(service, 'usage_meter', None)
    mcp_tools = mcp_tools or {}
    budget, ceiling, increment = RUN_BUDGETS[difficulty]
    if max_steps is not None:
        budget = ceiling = max_steps - 1
    if budget != 0:
        if ask_user is not None:
            tools.append(ASK_USER)
        if tools_enabled and any(file.text for file in attachments):
            tools.append(READ_ATTACHMENT)
        if session_files is not None:
            tools.append(LIST_ATTACHMENTS)
        if skill_names is not None:
            tools.append(LIST_SKILLS)
        if skill_operation is not None:
            tools.append(READ_SKILL)
            if run_skill_enabled:
                tools.append(RUN_SKILL)
        if remember_rule is not None:
            tools.append(MEMORY_TOOL)
        if save_file is not None:
            if group_files:
                function = SAVE_FILE_TOOL["function"]
                tools.append({**SAVE_FILE_TOOL, "function": {**function, "description": function["description"].replace("personal files", "the group file space").replace("CURRENT conversation folder", "group workspace")}})
            else:
                tools.append(SAVE_FILE_TOOL)
        if knowledge is not None:
            tools.extend((LIST_KNOWLEDGE, SEARCH_KNOWLEDGE))
        if read_office is not None:
            tools.extend(office_tool_definition(name) for name in office_tools)
        if write_office is not None:
            tools.extend(office_write_definition(name) for name in OFFICE_WRITE_INPUTS)
        if personal_files is not None:
            if group_files:
                for tool in PERSONAL_FILE_TOOLS:
                    function = tool["function"]
                    tools.append({**tool, "function": {**function, "name": function["name"].replace("personal", "group"),
                        "description": function["description"].replace("personal drive", "group file space").replace("current conversation workspace", "group workspace").replace("list_personal_files", "list_group_files")}})
            else:
                tools.extend(PERSONAL_FILE_TOOLS if file_tools is None else file_tools)
        if automation is not None:
            tools.extend(AUTOMATION_TOOLS)
        if browser is not None:
            tools.append(browser_tool)
        if invoke_mcp is not None:
            tools.extend(tool.definition for tool in mcp_tools.values())
    names = [tool["function"]["name"] for tool in tools]
    if scope := getattr(service, "context", None):
        scope.builtins = frozenset(names).difference(mcp_tools)
    titles = {**TOOL_TITLES, **AUTOMATION_TITLES, **PERSONAL_FILE_TITLES, **{name: tool.connector.name for name, tool in mcp_tools.items()}}
    titles.update({alias: PERSONAL_FILE_TITLES[original].replace('个人网盘', '群文件') for alias, original in file_aliases.items()})
    availability = (
        "本轮可调用工具 " + "、".join(f"{titles[name]}（{name}）" for name in names) + "。"
        if names else "本轮没有可调用工具。"
    )
    if "ask_user" in names:
        availability += (
            "需要用户作出决定或补充信息才能继续时，调用 ask_user 等待回答。一次可独立回答的多个问题应放在同一个 questions 数组中，全部回答后再推进工作。可设置 multiple 允许多选，设置 allow_text 允许自填。"
            "用户要求可点击的选项时也必须调用它。不要在普通回复里列出同样的待答选项。"
        )
    if MEMORY_TOOL_NAME in names:
        availability += (
            "本轮用户明确要求记住规则。请从当前或此前用户亲口确认的信息中确定要保存的内容。"
            "若内容明确，先调用 submit_memory_rule；若不明确，只询问缺失的信息。"
            "提交后按工具返回的状态回复。已提交待审核时无须重复调用，也不要声称已经生效。"
        )
    if write_office is not None or save_file is not None:
        availability += (
            " 文件创作：先确定用户需要的最终交付物和文件名，直接完成正式成果。不要为验证工具能力、样式或参数生成额外的用户文件。"
            "确实需要试写时使用 validate_only，成功只表示临时文件通过验证，不能作为已交付成果。"
            "修正当前轮中已生成的 Office 文件时传入原文件 ID，重复编辑同一个成果；除非用户要求多个版本，否则不要另外保存。"
        )
    if write_office is not None:
        availability += (
            " Word 页码：普通数字页码使用 page_number=page，省略 page_number_text，不擅自添加文字、前缀、后缀或页脚文本。"
            "只有用户明确指定文字格式，或要求复现模板实际页码样式时，才设置自定义页码文字。"
            "Word 标题：按照用户或模板实际格式设置字体、字号、颜色、对齐及大纲级别。新标题直接设置格式，"
            "不要自行指定 Word 预设标题样式或额外添加编号、项目符号。模板中已有格式按需原位复用。"
        )
    if tools:
        availability += (
            " 已完成用户目标时直接给出最终答复。仅在工具操作仍能推进任务时继续，避免重复执行同一操作。"
            "工具只能通过结构化工具调用请求，禁止把工具协议、调用参数或凭据写进正文。"
        )
    if messages and messages[0]["role"] == "system":
        messages[0] = {**messages[0], "content": messages[0]["content"] + "\n\n" + availability}
    display_remaining = MAX_REASONING_DISPLAY
    excerpts_remaining = MAX_REASONING_EXCERPTS
    save_argument_budget = 256 * 1024
    previews = trace_previews or TracePreview()
    seen_results = set()
    last_progress_step = 0
    completed_tools = dict()
    step = 0
    final_reason = None
    recovery_used = False
    closing_noted = False
    supplement_cursor = 0

    async def pull_supplements(seal=False):
        nonlocal supplement_cursor
        texts = await get_supplements(supplement_cursor, seal) if get_supplements else []
        supplement_cursor += len(texts)
        return [{"role": "user", "content": text} for text in texts]

    while True:
        messages.extend(await pull_supplements())
        step += 1
        if tools and final_reason is None:
            available_time = budget_timeout(remaining, FINAL_RESPONSE_RESERVE)
            if available_time == 0:
                final_reason = TIME_TO_FINALIZE
            elif budget is not None and step > budget:
                if ceiling is not None and budget < ceiling and last_progress_step and last_progress_step >= step - 2:
                    budget = min(ceiling, budget + increment)
                    yield "trace", {
                        "id": f"budget-{step}", "kind": "tool", "status": "completed",
                        "title": "自动延长执行", "detail": "近期工具结果有新进展，继续处理当前任务。",
                    }
                else:
                    final_reason = "已达到本轮执行预算" if budget == ceiling else "近期工具调用没有产生新结果"

        can_call = bool(tools) and final_reason is None
        options = {"tools": tools} if tools else {}
        request_messages = messages
        if final_reason:
            if tools:
                options["tool_choice"] = "none"
            if max_steps is None and not closing_noted and final_reason != TOOL_FORMAT_RECOVERY:
                closing_noted = True
                yield "trace", {
                    "id": "budget-final", "kind": "tool", "status": "completed",
                    "title": "整理最终答复", "detail": final_reason,
                }
            instruction = (
                f"本轮停止调用工具。{final_reason}。请现在整理最终答复。"
                "只输出自然语言答复。根据已有证据回答原请求，明确哪些已完成、哪些仍待确认。"
                "禁止输出工具调用标记、参数或凭据，不要声称执行了未完成的操作。"
            )
            request_messages = [*messages]
            if request_messages and request_messages[0]["role"] == "system":
                request_messages[0] = {**request_messages[0], "content": request_messages[0]["content"] + "\n\n" + instruction}
            else:
                request_messages.insert(0, {"role": "system", "content": instruction})
        reasoning, summary, shown_thought, answer = "", "", "", ""
        answer_filter, thought_filter, summary_filter = ToolMarkupFilter(), ToolMarkupFilter(), ToolMarkupFilter()
        excerpt_only = display_remaining < MAX_REASONING_EXCERPT_PER_STEP and excerpts_remaining > 0
        display_limit = (min(excerpts_remaining, MAX_REASONING_EXCERPT_PER_STEP)
                         if excerpt_only else min(display_remaining, MAX_REASONING_PER_STEP))
        reasoning_started = None
        last_trace_at = 0.0
        last_display = ""
        truncated = summary_truncated = False
        reasoning_closed = False
        calls = {}
        reasoning_id = f"reasoning-{step}"

        timed_out = False
        reported_usage, output_bytes, attempt = None, 0, {}
        try:
            timeout = budget_timeout(remaining, FINAL_RESPONSE_RESERVE if can_call else 2) if tools or final_reason else None
            if timeout == 0:
                raise TimeoutError
            async with asyncio.timeout(timeout):
                async with aclosing(bounded_deltas(service, model, request_messages, options, attempt)) as deltas:
                    async for delta, _ in deltas:
                        thought = thought_filter.feed(delta.get("reasoning_content") or "")
                        public = summary_filter.feed(delta.get("reasoning_summary") or "")
                        if track_context or usage_meter:
                            reported_usage = delta.get("context_usage") or reported_usage
                            output_bytes += context_text_size(thought) + context_text_size(delta.get("content") or "")
                            if delta.get("tool_calls"):
                                output_bytes += context_text_size(delta["tool_calls"])
                        if thought and can_call:
                            reasoning += thought
                            if len(reasoning) > MAX_REASONING:
                                raise HTTPException(502, "模型本轮推理超出长度限制")
                        if not reasoning_closed and (thought or public):
                            timestamp = monotonic()
                            if reasoning_started is None:
                                reasoning_started = timestamp
                            if public:
                                capacity = min(display_limit, MAX_REASONING_SUMMARY) - len(summary)
                                summary += public[:capacity]
                                summary_truncated = summary_truncated or len(public) > capacity
                            if thought:
                                capacity = display_limit - len(shown_thought)
                                shown_thought += thought[:capacity]
                                truncated = truncated or len(thought) > capacity
                            display = summary or shown_thought
                            if not last_trace_at or (display != last_display and timestamp - last_trace_at >= REASONING_UPDATE_INTERVAL):
                                last_trace_at, last_display = timestamp, display
                                yield "trace", reasoning_step(
                                    reasoning_id, "running", reasoning_started, summary, shown_thought,
                                    truncated, summary_truncated,
                                )
                        if reasoning_started is not None and not reasoning_closed and (delta.get("content") or delta.get("tool_calls")):
                            reasoning_closed = True
                            yield "trace", reasoning_step(
                                reasoning_id, "completed", reasoning_started, summary, shown_thought,
                                truncated, summary_truncated,
                            )
                        if text := answer_filter.feed(delta.get("content") or ""):
                            answer += text
                            yield "delta", text
                        if delta.get("tool_calls") and can_call:
                            collect_calls(calls, delta["tool_calls"])
                        elif delta.get("tool_calls") and not final_reason:
                            raise HTTPException(502, "模型请求了本轮未开启的工具")
        except (ContextLimit, OutputLimit):
            raise
        except TimeoutError:
            timed_out = True
        except HTTPException as exc:
            if not final_reason and not (can_call and completed_tools and exc.status_code == 504):
                raise
            timed_out = True
        finally:
            if request := attempt.get("request"):
                request_messages, options = request.messages, request.options
            if usage_meter and attempt.get("started") is not None:
                usage = reported_usage
                if usage is None and output_bytes:
                    usage = estimated_context_usage(request_messages, options.get("tools"), output_bytes)
                await usage_meter.record(attempt["started"], usage)

        if text := answer_filter.finish():
            answer += text
            yield "delta", text

        if reasoning_started is not None and not reasoning_closed:
            yield "trace", reasoning_step(
                reasoning_id, "completed", reasoning_started, summary, shown_thought, truncated, summary_truncated,
            )
        if excerpt_only:
            excerpts_remaining -= len(summary or shown_thought)
        else:
            display_remaining -= len(summary or shown_thought)
        if track_context and not timed_out:
            yield "context", reported_usage or estimated_context_usage(request_messages, options.get("tools"), output_bytes)
        fresh = await pull_supplements(seal=not calls and not timed_out and not answer_filter.blocked and (
            bool(answer.strip()) or not tools
        ))
        if fresh:
            if answer.strip():
                messages.append({"role": "assistant", "content": answer})
                yield "delta", "\n\n"
            messages.extend(fresh)
            continue
        if answer_filter.blocked and not calls:
            if not recovery_used and budget_timeout(remaining, 2) != 0:
                recovery_used = True
                if can_call and any(name in names for name in OFFICE_WRITE_INPUTS):
                    messages.append({"role": "user", "content": (
                        "上一条写在正文中的工具调用没有执行。若需要处理文件，请通过已声明的 Office 工具发出结构化调用，"
                        "参数使用工具 schema 中的 JSON 字段。请勿在正文输出工具协议。"
                    )})
                else:
                    final_reason = TOOL_FORMAT_RECOVERY
                yield "trace", {
                    "id": "tool-format", "kind": "tool", "status": "failed",
                    "title": "模型工具调用格式无效", "detail": BLOCKED_TOOL_NOTE,
                }
                continue
            yield "failure", BLOCKED_TOOL_NOTE
            return
        if final_reason:
            if timed_out or not answer.strip():
                if final_reason == TOOL_FORMAT_RECOVERY:
                    yield "failure", BLOCKED_TOOL_NOTE
                elif final_reason == TIME_TO_FINALIZE:
                    if not answer.strip():
                        tools_done = "、".join(list(completed_tools)[-5:])
                        progress = f"已记录完成的操作：{tools_done}。" if tools_done else "已保留本轮执行记录。"
                        yield "delta", "\n\n" + progress + "最终结论尚未生成。"
                    yield "failure", "最终答复超时，可从已有进度继续执行。"
                else:
                    summary = "、".join(list(completed_tools)[-5:])
                    evidence = f"已完成的工具操作：{summary}。" if summary else "当前没有可确认的工具结果。"
                    yield "failure", f"本轮未能完成全部答复。{final_reason}。{evidence}"
            return
        if timed_out and can_call:
            final_reason = TIME_TO_FINALIZE
            continue
        if not calls:
            if tools and not answer.strip():
                final_reason = "模型没有返回可用的文字答复"
                continue
            return
        ordered = [calls[index] for index in sorted(calls)]
        ids = [call["id"] for call in ordered]
        if len(set(ids)) != len(ids) or any(not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", id_) for id_ in ids):
            raise HTTPException(502, "模型工具调用标识无效")
        assistant = {"role": "assistant", "content": answer, "tool_calls": ordered}
        if reasoning:
            assistant["reasoning_content"] = reasoning
        messages.append(assistant)
        trace_steps = []
        for index, call in enumerate(ordered):
            name = call["function"]["name"]
            trace = {"id": f"tool-{step}-{index}", "kind": "tool", "title": titles.get(name, "未授权的工具调用")}
            if name in names:
                trace["name"] = name
                # Group task traces are shared with all members. Keep personal connector data private.
                if name != BROWSER_TOOL_NAME and (not group_files or name in OFFICE_INPUTS or name in OFFICE_WRITE_INPUTS):
                    trace["input"] = previews.preview(call["function"]["arguments"])
            if len(ordered) > 1:
                trace["batch"] = step
                yield "trace", {**trace, "status": "pending"}
            trace_steps.append(trace)
        question_calls = {}
        question_results = {}
        if ask_user is not None:
            for call in ordered:
                if call["function"]["name"] == "ask_user":
                    try:
                        question_calls[call["id"]] = parse_questionnaire(call["function"]["arguments"])
                    except ValidationError:
                        question_results[call["id"]] = {"error": "请提供 questions 数组，每个问题包含不同的选项或允许自填"}
        for call, trace in zip(ordered, trace_steps):
            started_at = monotonic()
            yield "trace", {**trace, "status": "running"}
            name = call["function"]["name"]
            try:
                if final_reason or budget_timeout(remaining, FINAL_RESPONSE_RESERVE) == 0:
                    raise TimeoutError
                timeout = None if name == "ask_user" else budget_timeout(remaining, FINAL_RESPONSE_RESERVE)
                async with asyncio.timeout(timeout):
                    if call["function"]["name"] == "ask_user" and "ask_user" in names:
                        if call["id"] not in question_results:
                            definitions = [question for group, _ in question_calls.values() for question in group]
                            answers = iter(await ask_user(definitions))
                            for call_id, (group, legacy) in question_calls.items():
                                responses = [next(answers) for _ in group]
                                question_results[call_id] = responses[0] if legacy else {
                                    "answers": [{"prompt": question.prompt, **response}
                                                for question, response in zip(group, responses)]}
                        result = question_results[call["id"]]
                    elif name == MEMORY_TOOL_NAME and name in names:
                        try:
                            rule = RuleInput.model_validate_json(call["function"]["arguments"])
                        except ValidationError:
                            result = {"error": "请提供经验名称、适用条件和明确的规则正文"}
                        else:
                            result = await remember_rule(rule)
                    elif name in (READ_SKILL_NAME, RUN_SKILL_NAME) and name in names:
                        schema = ReadSkillInput if name == READ_SKILL_NAME else RunSkillInput
                        try:
                            arguments = schema.model_validate_json(call["function"]["arguments"])
                        except ValidationError:
                            result = {"error": "技能包工具参数无效"}
                        else:
                            result = await skill_operation(name, arguments)
                    elif (name in PERSONAL_FILE_TITLES or name in file_aliases) and name in names:
                        result = await personal_files(file_aliases.get(name, name), call["function"]["arguments"])
                    elif name in AUTOMATION_TITLES and name in names:
                        result = await automation(name, call["function"]["arguments"])
                    elif call["function"]["name"] == BROWSER_TOOL_NAME and BROWSER_TOOL_NAME in names:
                        try:
                            arguments = BrowserAction.model_validate_json(call["function"]["arguments"])
                        except ValidationError:
                            result = {"error": "浏览器操作参数无效，请检查网页地址或目标标签页"}
                        else:
                            trace["input"] = arguments.model_dump(exclude={"text", "url"}, exclude_none=True)
                            yield "trace", {**trace, "status": "running"}
                            result = await browser(arguments)
                            if arguments.action == "open" and result.get("tabs"):
                                trace["input"]["tab_id"] = result["tabs"][0]["id"]
                    elif (mcp_name := call["function"]["name"]) in mcp_tools and mcp_name in names:
                        try:
                            arguments = json.loads(call["function"]["arguments"])
                            if not isinstance(arguments, dict):
                                raise ValueError
                        except (ValueError, RecursionError):
                            result = {"error": "MCP 工具参数无效"}
                        else:
                            result = await invoke_mcp(mcp_tools[mcp_name], arguments)
                    elif (office_name := call["function"]["name"]) in OFFICE_WRITE_INPUTS and office_name in names:
                        raw_args = call["function"]["arguments"]
                        save_argument_budget -= len(raw_args)
                        if save_argument_budget < 0:
                            raise HTTPException(502, "模型本轮生成的文件内容超出总长度限制")
                        schema = OFFICE_WRITE_INPUTS[office_name][0]
                        try:
                            arguments = schema.model_validate_json(raw_args)
                        except ValidationError as exc:
                            result = office_validation_failure(exc)
                            result["hint"] = "按字段路径修正后重试。name 要含对应扩展名；source_file_id 使用附件 ID；填空字段使用模板检查返回的 ID。"
                        else:
                            result = await write_office(office_name, arguments)
                            if result.get("error"):
                                result["hint"] = "本次改动未保存。可以检查当前附件，仅修正失败的操作后重试。"
                    elif call["function"]["name"] == SAVE_FILE_NAME and SAVE_FILE_NAME in names:
                        raw_args = call["function"]["arguments"]
                        save_argument_budget -= len(raw_args)
                        if save_argument_budget < 0:
                            raise HTTPException(502, "模型本轮生成的文件内容超出总长度限制")
                        try:
                            arguments = SaveFileInput.model_validate_json(raw_args)
                        except ValidationError as exc:
                            details = "; ".join(f"{'.'.join(map(str, error['loc']))}: {error['msg']}" for error in exc.errors(include_input=False))
                            result = {"error": "文件保存参数无效：" + details[:1200],
                                      "hint": "文本使用 name+content；插件 ZIP 使用 name（.zip）+entries（每项 path、content），不要同时传 content/source_file_id。"}
                        else:
                            result = await save_file(arguments)
                    elif call["function"]["name"] in names and call["function"]["name"] in ("list_knowledge_libraries", "search_knowledge"):
                        raw_args = call["function"]["arguments"]
                        try:
                            if call["function"]["name"] == "search_knowledge":
                                arguments = KnowledgeSearchInput.model_validate_json(raw_args).model_dump()
                            elif json.loads(raw_args) == {}:
                                arguments = {}
                            else:
                                raise ValueError
                        except (ValueError, RecursionError):
                            result = {"error": "知识库工具参数无效"}
                        else:
                            result = await knowledge(**arguments)
                    elif call["function"]["name"] in names and call["function"]["name"] in OFFICE_INPUTS:
                        name = call["function"]["name"]
                        schema, _ = OFFICE_INPUTS[name]
                        try:
                            arguments = schema.model_validate_json(call["function"]["arguments"])
                        except ValidationError as exc:
                            result = office_validation_failure(exc)
                        else:
                            result = await read_office(name, arguments)
                    else:
                        result = tool_result(call, names, attachments, session_files, skill_names)
            except TimeoutError:
                final_reason = TIME_TO_FINALIZE
                result = {"error": "已为最终答复保留时间，工具操作未能确认完成"}
            except HTTPException as exc:
                yield "trace", {**trace, "status": "failed", "detail": redact_text(exc.detail)[:1000],
                                "output": {"status_code": exc.status_code}}
                raise
            error = result.get("error")
            script = name == RUN_SKILL_NAME
            if script and result.get("exit_code") and not error:
                error = f"脚本退出码 {result['exit_code']}"
            detail = error or ("临时文件验证通过" if result.get("validated") and not result.get("saved") else result.get("selection") or result.get("name"))
            if detail is None:
                for key, label in (("skills", "项技能"), ("attachments", "个附件"),
                                   ("items", "条片段"), ("libraries", "个知识库"), ("tabs", "个网页")):
                    if key in result:
                        detail = f"找到 {len(result[key])} {label}"
                        break
            if result.get("location"):
                detail = f"{detail} · {result['location']}"
            if detail is not None:
                detail = redact_text(detail)[:1200]
            if name in names and (not group_files or name in OFFICE_INPUTS or name in OFFICE_WRITE_INPUTS):
                visible = browser_preview(result) if name == BROWSER_TOOL_NAME else result
                output = {key: value for key, value in visible.items() if key != "error"}
                trace["output"] = previews.terminal(output) if script else previews.preview(output)
            yield "trace", {**trace, "status": "failed" if error else "completed",
                            "detail": detail, "duration_ms": round((monotonic() - started_at) * 1000)}
            if on_file_result and name in names and (name in OFFICE_WRITE_INPUTS or name == SAVE_FILE_NAME):
                on_file_result(name, call["function"]["arguments"], result)
            content = json.dumps(result, ensure_ascii=False)
            messages.append({"role": "tool", "tool_call_id": call["id"], "content": content})
            if not error:
                completed_tools[trace["title"]] = None
                signature = (name, sha256(content.encode()).digest())
                if signature not in seen_results:
                    seen_results.add(signature)
                    last_progress_step = step
