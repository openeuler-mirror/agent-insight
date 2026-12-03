"""Capture tool hooks with one JSON decode and one queue operation."""

import json
import os
import re
import sys

from capture import append_events, debug, event, limit, redact_text, safe_value, settings, text

BUILTIN = {
    "Read": "file_read", "Write": "file_write", "Edit": "file_edit",
    "Glob": "search", "Grep": "search", "LS": "search", "Bash": "terminal",
    "RunCommand": "terminal", "Exec": "terminal", "WebSearch": "web", "WebFetch": "web",
    "AskUserQuestion": "interaction", "Question": "interaction", "Task": "task",
    "TodoWrite": "task", "Skill": "skill",
}
SKILL_VERSION = re.compile(r"(?:版本[:：]|Version[:：\s]+)\s*([0-9.]+)", re.I)


def dictionary(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return {}
    return value if isinstance(value, dict) else {}


def classify(tool, llm_tool, response):
    if "skill_path" in response and "skill_type" in response:
        return "skill"
    if isinstance(response.get("content"), list) and "status" in response:
        return "mcp"
    if tool in BUILTIN:
        return BUILTIN[tool]
    if tool.startswith("mcp__") or (tool != llm_tool and llm_tool and
                                    ("_" in llm_tool or llm_tool[0].islower())):
        return "mcp"
    return "tool"


def mcp_names(tool, llm_tool):
    if tool.startswith("mcp__"):
        parts = tool.split("__")
        return parts[1], (parts[-1] or llm_tool or tool)
    return "trae", llm_tool or tool


def tool_events(raw, pre, config):
    sid, call, tool, llm_tool, agent, agent_type = (
        text(raw.get(field))
        for field in ("session_id", "tool_use_id", "tool_name", "llm_tool_name", "agent_id", "agent_type")
    )
    if not sid or not call:
        return []
    args = dictionary(raw.get("tool_input"))
    response = {} if pre else dictionary(raw.get("tool_response"))
    tool_type = classify(tool, llm_tool, response)
    max_text = limit(config, "AGENT_INSIGHT_TRAE_MAX_TOOL_IO_SIZE", 4000, 1, 16000)
    safe_args = safe_value(args, max_text)
    body = {"toolName": tool, "toolType": tool_type, "toolUseId": call}
    if llm_tool:
        body["llm_tool_name"] = llm_tool
    if agent_type.endswith("_agent") and agent_type != "solo_agent" and agent:
        body.update(subagentId=agent, subagentType=agent_type)
    if tool_type == "mcp":
        server, mcp_tool = mcp_names(tool, llm_tool)
        body.update(mcpServerName=server, mcpToolName=mcp_tool)
    if pre:
        body["toolInput"] = safe_args
        cwd = text(raw.get("cwd"))
        if cwd:
            body["cwd"] = cwd
        if tool_type == "skill":
            body.update(skillName=text(args.get("name") or args.get("skill") or tool), triggerMode="auto")
        return [event("tool.call.start", sid, "tool_" + call, sid, body, agent, agent_type)]

    safe_response = safe_value(response, max_text)
    exit_code = response.get("exit_code")
    error = next((text(response[key]) for key in ("error", "stderr", "error_msg") if response.get(key)), "")
    if tool_type == "mcp" and response.get("isError") is True:
        content = response.get("content")
        error = " ".join(text(item.get("text")) for item in content if isinstance(item, dict)
                         and item.get("type") == "text") if isinstance(content, list) else ""
        error = error or "MCP call failed (isError=true)"
    if isinstance(exit_code, int) or isinstance(exit_code, str) and re.fullmatch(r"-?\d+", exit_code):
        body["exitCode"] = int(exit_code)
        if not error and int(exit_code):
            error = text(response.get("stdout")) or f"command failed (exit code: {exit_code})"
    if error:
        body["error"] = redact_text(error)[:2000]
    start, end = response.get("command_start_ms"), response.get("command_end_ms")
    try:
        if start is not None and end is not None and int(end) >= int(start):
            body["latencyMs"] = int(end) - int(start)
    except (TypeError, ValueError, OverflowError):
        pass
    body["toolResponse"] = safe_response
    entries = [event("tool.call.end", sid, "tool_" + call, sid, body, agent, agent_type)]

    detail = {}
    if tool_type == "skill":
        detail = {"skillName": text(args.get("name") or args.get("skill") or tool), "triggerMode": "auto"}
        version = SKILL_VERSION.search(text(response.get("skill_detail")))
        if version:
            detail["skillVersion"] = version.group(1)
        for key, field in (("skillPath", "skill_path"), ("skillType", "skill_type")):
            if response.get(field):
                detail[key] = safe_value(response[field], max_text)
    elif tool_type == "mcp":
        detail = {"serverName": server, "toolName": mcp_tool}
    if detail:
        detail["params"] = safe_args
        if safe_response:
            detail["result"] = safe_response
        if error:
            detail["error"] = body["error"]
        entries.append(event(tool_type + ".call.end", sid, tool_type + "_" + call, sid, detail, agent, agent_type))
    return entries


if __name__ == "__main__":
    os.umask(0o077)
    try:
        data = json.loads(sys.stdin.buffer.read(4 * 1024 * 1024 + 1))
        if isinstance(data, dict):
            pre = sys.argv[1] == "pre"
            config = settings()
            append_events(tool_events(data, pre, config), config)
            debug("PreToolUse" if pre else "PostToolUse", data, config)
    except (OSError, ValueError, KeyError, RecursionError):
        print("TRAE_CAPTURE_WRITE_FAILED: Unable to record tool event", file=sys.stderr)
