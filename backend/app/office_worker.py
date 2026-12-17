"""Isolated-entry subprocess for approved TimeVerse Office MCP operations."""

from bisect import bisect_right
import os
from pathlib import Path
import re
import runpy
import resource
import sys


def replace_in_runs(runs, find, replace):
    starts = [0]
    parts = []
    for run in runs:
        parts.append(run.text)
        starts.append(starts[-1] + len(run.text))
    matches = list(re.finditer(re.escape(find), "".join(parts)))
    for match in reversed(matches):
        first = bisect_right(starts, match.start()) - 1
        last = bisect_right(starts, match.end() - 1) - 1
        head = runs[first].text[:match.start() - starts[first]]
        tail = runs[last].text[match.end() - starts[last]:]
        runs[first].text = head + replace + (tail if first == last else "")
        for index in range(first + 1, last):
            runs[index].text = ""
        if first != last:
            runs[last].text = tail
    return len(matches)


def replace_word_text(filename, find_text, replace_text):
    from docx import Document

    if filename != "attachment.docx" or not find_text:
        raise ValueError("Invalid document edit")
    document = Document(filename)
    seen = set()

    def replace_in_container(container):
        count = sum(replace_in_runs(p.runs, find_text, replace_text) for p in container.paragraphs)
        for table in container.tables:
            for row in table.rows:
                for cell in row.cells:
                    if cell._tc not in seen:
                        seen.add(cell._tc)
                        count += replace_in_container(cell)
        return count

    count = replace_in_container(document)
    document.save(filename)
    return {"replaced_count": count}


def replace_slide_text(filename, slide_idx, find_text, replace_text):
    from pptx import Presentation

    if filename != "attachment.pptx" or not find_text:
        raise ValueError("Invalid slide edit")
    presentation = Presentation(filename)
    if not 0 <= slide_idx < len(presentation.slides):
        raise ValueError("Slide outside presentation")
    count = 0
    for shape in presentation.slides[slide_idx].shapes:
        if shape.has_text_frame:
            for paragraph in shape.text_frame.paragraphs:
                count += replace_in_runs(paragraph.runs, find_text, replace_text)
    presentation.save(filename)
    return {"replaced_count": count}


def run():
    memory = 1024 ** 3
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_CPU, (12, 12))
    output_limit = int(sys.argv[1])
    resource.setrlimit(resource.RLIMIT_FSIZE, (output_limit, output_limit))

    from mcp.types import Tool
    from timeverse_office_doc_mcp.server import TOOL_DEFINITIONS, TOOL_HANDLERS, audit_logger, main

    allowed = set(sys.argv[2:])
    for name, handler in (("app_word_replace_text", replace_word_text), ("app_ppt_replace_text", replace_slide_text)):
        if name in allowed:
            TOOL_HANDLERS[name] = handler
            fields = {field: {"type": "string"} for field in ("filename", "find_text", "replace_text")}
            if handler is replace_slide_text:
                fields["slide_idx"] = {"type": "integer"}
            TOOL_DEFINITIONS.append(Tool(name=name, input_schema={
                "type": "object", "properties": fields, "required": list(fields),
            }))
    # Isolated mode excludes the script directory from sys.path. Add only our application folder.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    for name, filename, handler in (
        ("app_word_layout", "word_layout.py", "apply_word_layout"),
        ("app_word_inspect", "word_templates.py", "inspect_word_template"),
    ):
        if name not in allowed:
            continue
        function = runpy.run_path(str(Path(__file__).with_name(filename)))[handler]
        TOOL_HANDLERS[name] = function
        TOOL_DEFINITIONS.append(Tool(name=name, input_schema={
            "type": "object",
            "properties": {"filename": {"type": "string"}, "options": {"type": "object"}},
            "required": ["filename", "options"],
        }))
    for name in tuple(TOOL_HANDLERS):
        if name not in allowed:
            del TOOL_HANDLERS[name]
    TOOL_DEFINITIONS[:] = [tool for tool in TOOL_DEFINITIONS if tool.name in allowed]
    audit_logger.log_path = os.path.abspath("audit.log")
    main()


if __name__ == "__main__":
    run()
