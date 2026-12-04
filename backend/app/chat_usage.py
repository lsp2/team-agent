from math import ceil
import json


def provider_context_usage(usage):
    if not isinstance(usage, dict):
        return None

    def count(value):
        return value if type(value) is int and 0 <= value <= 1_000_000_000 else None

    input_tokens = count(usage.get("prompt_tokens"))
    output_tokens = count(usage.get("completion_tokens"))
    if input_tokens is None or output_tokens is None:
        return None
    result = {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": max(input_tokens + output_tokens, count(usage.get("total_tokens")) or 0),
        "source": "provider",
    }
    input_details = usage.get("prompt_tokens_details")
    output_details = usage.get("completion_tokens_details")
    cache = count(input_details.get("cached_tokens")) if isinstance(input_details, dict) else None
    if cache is None:
        cache = count(usage.get("prompt_cache_hit_tokens"))
    reasoning = count(output_details.get("reasoning_tokens")) if isinstance(output_details, dict) else None
    if cache is not None and cache <= input_tokens:
        result["cached_tokens"] = cache
    if reasoning is not None and reasoning <= output_tokens:
        result["reasoning_tokens"] = reasoning
    return result


def context_text_size(value):
    if isinstance(value, str):
        return len(value.encode("utf-8", errors="replace"))
    return context_text_size(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def estimated_context_usage(messages, tools, output_bytes):
    text_messages = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            content = [part for part in content if isinstance(part, dict) and part.get("type") == "text"]
        text_messages.append({**message, "content": content})
    # The serialized text approximates the prompt when no model tokenizer or usage is available.
    # Image payloads are deliberately excluded. Their base64 length is not a model token count.
    input_tokens = ceil(context_text_size(text_messages) / 4)
    if tools:
        input_tokens += ceil(context_text_size(tools) / 4)
    output_tokens = ceil(output_bytes / 4)
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": input_tokens + output_tokens,
        "source": "estimated",
    }
