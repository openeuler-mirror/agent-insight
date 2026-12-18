#!/usr/bin/env python3
"""trace_bundle_to_trajectory.py — 把 agent-insight 导出的 trace bundle 归一化成 trajectory.json。

用法：
    # 1) 先在 Agent-insight 页面（http://localhost:3000/trace）点「导出」拿到 JSON；
    #    或直接调 API：
    #    curl "http://localhost:3000/api/observe/traces/export?executionId=<id>&user=<user>" -o bundle.json
    python3 scripts/trace_bundle_to_trajectory.py bundle.json --out trajectory.json

    # 可选：--goal 覆盖从 bundle 推出的 goal；--max-steps 截断；--keep-system 保留 system 消息

输入：agent-insight.trace-bundle v1
    {format, version, exportedAt, rootExecutionId, executions:[{execution, session}]}
    session.interactions[] = {role, agent, content, timestamp, timeInfo, name, tool_calls[]}
        tool_calls[] = {id, type, state, function:{name, arguments}, output, result}
    session.langfuseTraceNodes[] = 可选的 span 级视图（kind: agent/llm/tool）

输出：本 skill 唯一认的归一化格式（见 references/input-format.md）
    {trace_id, goal, metadata, events:[{event_id, step_index, agent_name, event_type,
     input, belief, output, error, status, parent_id, artifacts, meta}]}

设计要点（都是实测踩过的坑）：
- 保留真实用户输入；请求历史补足未单独采集的输入。query 仅是元数据。
- 工具动作与返回形态为 `tool: {args}\\n-> {result}`，状态来自结构化观测字段。
- 子 agent 保留独立来源。系统消息可用 --keep-system 纳入诊断事件。
"""

from __future__ import annotations

import argparse
from datetime import datetime
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

BUNDLE_FORMAT = "agent-insight.trace-bundle"

# tool_call.state → status（agent-insight 各框架的写法不统一，全部收进来）
OK_STATES = {"success", "completed", "ok", "passed", "done"}
FAIL_STATES = {"error", "failed", "failure", "rejected", "timeout", "cancelled", "canceled"}
COLLECTOR_TITLES = {
    "qoder": "Qoder session",
    "qwencode": "Qwen Code Session",
    "llamaindex": "LlamaIndex Session",
    "langfuse": "Langfuse LangGraph Session",
    "langfuse-langgraph": "Langfuse LangGraph Session",
    "jiuwenswarm": "jiuwenswarm run",
}


def state_name(state: Any) -> str:
    if isinstance(state, dict):
        state = state.get("status")
    return str(state or "").strip().lower()


def status_of_state(state: Any) -> Optional[str]:
    s = state_name(state)
    if not s:
        return None
    if s in FAIL_STATES:
        return "failure"
    if s in OK_STATES:
        return "success"
    return "unknown"


def as_text(value: Any) -> str:
    """tool_calls.function.arguments 可能是 JSON 字符串，也可能是对象。"""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False)
    except Exception:
        return str(value)


def call_command(call: Dict[str, Any]) -> str:
    """取出该 tool_call 的可读命令/参数。"""
    fn = call.get("function") or {}
    name = str(fn.get("name") or call.get("name") or "tool")
    args = fn.get("arguments", call.get("arguments"))
    if args is None and isinstance(call.get("state"), dict):
        args = call["state"].get("input")
    raw = as_text(args)
    cmd = raw.strip()
    # arguments 常是 {"command": "..."} 这样的 JSON，拆出真正的那条命令
    if cmd.startswith("{"):
        try:
            obj = json.loads(cmd)
            if isinstance(obj, dict):
                for key in ("command", "cmd", "file_path", "path", "pattern", "query", "name"):
                    if key in obj:
                        val = as_text(obj[key]).strip()
                        return f"{name}: {val}" if val else name
                # 没有已知键 → 保留紧凑 JSON
                return f"{name}: {json.dumps(obj, ensure_ascii=False, sort_keys=True)}"
        except Exception:
            pass
    return f"{name}: {cmd}" if cmd else name


def call_result(call: Dict[str, Any]) -> Any:
    out = call.get("output")
    if out is None:
        out = call.get("result")
    if out is None and isinstance(call.get("state"), dict):
        out = call["state"].get("output")
    return out


def role_of(item):
    role = str(item.get("role") or item.get("type") or "").strip().lower()
    if item.get("trace_kind") == "user" or role == "human":
        return "user"
    return role


def interaction_view(item):
    response = item.get("responseMessage")
    view = {**response, **item} if isinstance(response, dict) else item
    if isinstance(response, dict) and not view.get("content") and response.get("text"):
        view["content"] = response["text"]
    calls = view.get("tool_calls") or view.get("toolCalls")
    return {**view, "tool_calls": calls} if calls else view


def captured_user(item):
    return role_of(item) == "user" and not (item.get("trace_synthetic") or item.get("traceReconstruction"))


def message_text(value):
    if isinstance(value, list):
        return "\n".join(part if isinstance(part, str) else message_text(part.get("text", part.get("content")))
                         for part in value if isinstance(part, str) or isinstance(part, dict)
                         and part.get("type") in ("text", "input_text", "output_text", "reasoning", "thinking"))
    return as_text(value)


def request_messages(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    if isinstance(value, dict):
        value = value.get("messages")
    return value if isinstance(value, list) else []


def timestamp_of(item):
    value = (item.get("timeInfo") or {}).get("created") or item.get("timestamp")
    if isinstance(value, (int, float)) and value > 0:
        return value if value < 100_000_000_000 else value / 1000
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            pass


def error_text(value):
    return as_text(value.get("message") if isinstance(value, dict) else value).strip()


def exit_code_of(*records):
    for record in records:
        if isinstance(record, dict):
            for key in ("exit_code", "exitCode", "returncode", "returnCode"):
                value = record.get(key)
                if not isinstance(value, bool) and re.fullmatch(r"[+-]?\d+", str(value)):
                    return int(value)
    return None


def structured_status(value, error="", exit_code=None):
    try:
        failed = exit_code is not None and int(exit_code) != 0
    except (TypeError, ValueError):
        failed = False
    return "failure" if error or failed else status_of_state(value) or "unknown"


def observed_signal(record, state):
    return record.get("observed_signal") or ("timeout_killed" if state_name(state) == "timeout" else None)


def root_execution(bundle: Dict[str, Any]) -> Dict[str, Any]:
    root_id = str(bundle.get("rootExecutionId") or "")
    execs = bundle.get("executions") or []
    for node in execs:
        if str((node.get("execution") or {}).get("id")) == root_id:
            return node
    return execs[0] if execs else {}


def _ws(s: Any) -> str:
    return " ".join(str(s or "").split())


def span_interactions(session):
    for span in session.get("langfuseTraceNodes") or []:
        if span.get("visibility") == "collapsed" or not span.get("spanId"):
            continue
        kind = span.get("kind")
        output = span.get("output")
        model_output = output if isinstance(output, dict) and kind == "llm" else {}
        yield {
            "role": {"llm": "assistant", "tool": "tool"}.get(kind, "trace"),
            "trace_kind": kind, "trace_name": span.get("name"),
            "content": model_output.get("content", model_output.get("text", output)),
            "reasoning_content": model_output.get("reasoning_content"), "status": span.get("status"),
            "trace_args": span.get("input") if kind == "tool" else None,
            "error": span.get("statusMessage") if span.get("status") == "error" else None,
            "timestamp": span.get("startedAt"), "model": span.get("model"), "tool_call_id": span.get("toolCallId"),
            "requestMessages": request_messages(span.get("input")) if kind == "llm" else [],
            "_source_span": span["spanId"],
        }


def iter_steps(node: Dict[str, Any], keep_system: bool, excluded_user_inputs: list) -> List[Dict[str, Any]]:
    session = node.get("session") or {}
    execution = node.get("execution") or {}
    default_agent = str(execution.get("agentName") or execution.get("framework") or "agent")
    interactions = [interaction_view(item) if isinstance(item, dict) else item
                    for item in session.get("interactions") or []]
    first_user = next((index for index, item in enumerate(interactions)
                       if isinstance(item, dict) and role_of(item) == "user"), None)
    title = COLLECTOR_TITLES.get(str(execution.get("framework") or "").lower())
    if first_user is not None and title and message_text(interactions[first_user].get("content")).strip() == title:
        # Old collectors did not mark their leading display title. Independent request messages can still establish it.
        interactions[first_user] = {**interactions[first_user], "trace_synthetic": True}
    span_ids = {item.get("spanId") for item in interactions if isinstance(item, dict)}
    by_span = {span["spanId"]: span for span in session.get("langfuseTraceNodes") or [] if span.get("spanId")}
    tool_spans = {span["toolCallId"]: span for span in by_span.values()
                  if span.get("kind") == "tool" and span.get("toolCallId") and span.get("visibility") != "collapsed"}
    returned_ids = {item.get("tool_call_id") for item in interactions if isinstance(item, dict)
                    and item.get("tool_call_id") and (role_of(item) == "tool" or item.get("trace_kind") == "tool")}
    request_return_ids = {message["tool_call_id"] for item in interactions if isinstance(item, dict)
                          for message in request_messages(item.get("requestMessages"))
                          if isinstance(message, dict) and role_of(message) == "tool"
                          and isinstance(message.get("tool_call_id"), str)}
    call_ids = {call.get("id") for item in interactions if isinstance(item, dict)
                for call in item.get("tool_calls") or [] if isinstance(call, dict) and call.get("id")}
    represented_calls = returned_ids | request_return_ids | call_ids
    extra_spans = [item for item in span_interactions(session)
                   if item["_source_span"] not in span_ids and
                   item["tool_call_id"] not in represented_calls]
    interactions.extend(extra_spans)
    seen_users = {_ws(message_text(item.get("content") or item.get("parts"))) for item in interactions
                  if isinstance(item, dict) and captured_user(item)}
    seen_tool_returns = set(returned_ids)
    steps: List[Dict[str, Any]] = []

    for interaction_index, item in enumerate(interactions):
        if not isinstance(item, dict):
            continue
        source_ref = {"executionId": execution.get("id")}
        if item.get("_source_span"):
            source_ref["spanId"] = item["_source_span"]
        else:
            source_ref["interactionIndex"] = interaction_index
        role = role_of(item)
        agent = str(item.get("agent") or default_agent)
        content = message_text(item.get("content") or (item.get("parts") if role in ("user", "system", "developer") else None)).strip()
        calls = item.get("tool_calls") or []
        timestamp = timestamp_of(item)

        def append(event_type, *, source=source_ref, input_text=None, belief=None, output=None, error=None, status="unknown", **meta):
            steps.append({
                "agent_name": agent, "event_type": event_type, "input": input_text, "belief": belief,
                "output": output, "error": error, "status": status, "_timestamp": timestamp,
                "meta": {"source": "agent-insight", "source_refs": [source], "role": role, **meta},
            })

        messages = request_messages(item.get("requestMessages"))
        input_span = None
        if not messages and item.get("spanId"):
            input_span = by_span.get(item["spanId"])
            messages = request_messages((input_span or {}).get("input"))
        for message_index, message in enumerate(messages):
            if not isinstance(message, dict):
                continue
            text = message_text(message.get("content")).strip()
            source = {**source_ref, "messageIndex": message_index}
            if input_span:
                source["spanId"] = input_span["spanId"]
            call_id = message.get("tool_call_id")
            if role_of(message) == "tool" and isinstance(call_id, str) and call_id not in seen_tool_returns:
                seen_tool_returns.add(call_id)
                span = tool_spans.get(call_id, {})
                status = span.get("status") if span.get("status") == "error" else message.get("status") or span.get("status")
                error = error_text(message.get("error") or (span.get("statusMessage") if status == "error" else None))
                code = exit_code_of(message, message.get("content"), span.get("output"))
                append("tool_result", source=source, output=text, error=error or None, role="tool",
                       status=structured_status(status, error, code),
                       tool=message.get("name") or span.get("name"), call_id=call_id, returncode=code)
                continue
            if not captured_user(message):
                continue
            key = _ws(text)
            if key and key not in seen_users:
                seen_users.add(key)
                append("user_input", source=source, output=text, role="user")

        if role == "user":
            if content:
                if captured_user(item):
                    append("user_input", output=content)
                else:
                    excluded_user_inputs.append(source_ref)
            continue
        if role in ("system", "developer"):
            if keep_system and content and not item.get("trace_synthetic"):
                append("system_prompt", output=content)
            continue

        error = error_text(item.get("error") or item.get("error_summary"))
        state = item.get("trace_status") or item.get("status") or item.get("state")
        if (role == "tool" or item.get("trace_kind") == "tool") and not calls:
            result = item.get("trace_output")
            if result is None:
                result = item.get("content")
            item_state = state
            span = by_span.get(item.get("spanId")) or tool_spans.get(item.get("tool_call_id")) or {}
            if span.get("kind") == "tool":
                if result is None:
                    result = span.get("output")
                if span.get("status") == "error":
                    error = error or error_text(span.get("statusMessage"))
                    state = "error"
                elif status_of_state(state) in (None, "unknown"):
                    state = span.get("status")
            code = exit_code_of(item, item_state, result, span.get("output"))
            source = {**source_ref, "spanId": span["spanId"]} if span.get("kind") == "tool" else source_ref
            append("tool_result", source=source, input_text=as_text(item.get("trace_args") or item.get("arguments") or span.get("input")) or None,
                   output=message_text(result),
                   error=error or None, status=structured_status(state, error, code),
                   returncode=code, observed_signal=observed_signal(item, state),
                   role="tool", tool=item.get("trace_name") or item.get("name"), call_id=item.get("tool_call_id"))
            continue

        parts = item.get("content_blocks") or item.get("parts") or item.get("content")
        parts = [p for p in parts if isinstance(p, dict)] if isinstance(parts, list) else []
        reasoning = item.get("reasoning_content") or item.get("reasoning") or item.get("thinking") or message_text(
            [p for p in parts if p.get("type") in ("thinking", "reasoning")])
        plain = content if not isinstance(item.get("content"), list) and content != reasoning else ""
        written = message_text([p for p in parts if p.get("type") in ("text", "output_text")]) or plain
        model = item.get("trace_kind") == "llm" or role in ("assistant", "subagent", "opencode")
        belief = "\n".join(dict.fromkeys(part.strip() for part in (reasoning, written) if isinstance(part, str) and part.strip()))
        if not calls:
            # A span with only usage or error is still a recorded operation.
            if role or item.get("trace_kind") or content or error:
                append("agent.step" if model else "observation", belief=(belief or None) if model else None,
                       output=(written or None) if model else content or as_text(item.get("trace_output")) or None,
                       error=error or None, status=structured_status(state, error),
                       role="assistant" if model else role)
            continue

        submission = written if item.get("trace_name") == "Bench submission summary" else ""
        model_text = reasoning if submission else belief
        for call_index, call in enumerate(calls):
            if not isinstance(call, dict):
                continue
            command = call_command(call)
            result = call_result(call)
            call_id = call.get("id")
            span = tool_spans.get(call_id, {}) if call_id not in returned_ids and call_id not in request_return_ids else {}
            if result is None:
                result = span.get("output")
            out = as_text(result)
            call_state = call.get("state")
            failure = error_text(call.get("error") or (call_state.get("error") if isinstance(call_state, dict) else None))
            code = exit_code_of(call, call_state, result, span.get("output"))
            state = call_state if state_name(call_state) else call.get("status")
            if span.get("status") == "error":
                failure = failure or error_text(span.get("statusMessage"))
                state = "error"
            elif status_of_state(state) in (None, "unknown"):
                state = span.get("status") or state
            status = structured_status(state, failure, code)
            text = f"{command}\n-> {out}" if result is not None else command
            # Some collectors mirror a tool return in the same interaction. Keep the actual model text.
            mirrored = bool(model_text and out and _ws(model_text) in _ws(out))
            source = {**source_ref, "toolCallIndex": call_index}
            if span:
                source["spanId"] = span["spanId"]
            append("agent.step", source=source,
                   belief=None if mirrored else model_text or None, output=text,
                   error=failure if failure and _ws(failure) not in _ws(out) else None,
                   status=status, role="assistant" if model else role,
                   tool=(call.get("function") or {}).get("name") or call.get("name") or "tool",
                   call_id=call_id, returncode=code, observed_signal=observed_signal(call, state),
                   **({"submission_summary": submission} if submission and call_index == 0 else {}))
            if not mirrored:
                model_text = ""
    if extra_spans:
        timed = iter(sorted((step for step in steps if step["_timestamp"] is not None),
                            key=lambda step: step["_timestamp"]))
        steps = [next(timed) if step["_timestamp"] is not None else step for step in steps]
    return steps


def convert(bundle: Dict[str, Any], goal_override: str = "",
            keep_system: bool = False, max_steps: int = 0) -> Dict[str, Any]:
    fmt = str(bundle.get("format") or "")
    if fmt != BUNDLE_FORMAT:
        raise SystemExit(
            f"输入不是 agent-insight trace bundle（format={fmt!r}）。\n"
            f"请在 http://localhost:3000/trace 选择一条轨迹点「导出」，或调 "
            f"/api/observe/traces/export?executionId=<id>&user=<user>。"
        )

    root = root_execution(bundle)
    root_id = str((root.get("execution") or {}).get("id") or bundle.get("rootExecutionId") or "trace")
    goal = goal_override.strip()
    goal_step = None

    # 主 execution 的事件在前，子 agent 的追加在后（step_index 全局连续）
    ordered: List[Dict[str, Any]] = []
    excluded_user_inputs = []
    execs = [root] + [n for n in bundle.get("executions") or [] if n is not root]
    for node in execs:
        execution = node.get("execution") or {}
        steps = iter_steps(node, keep_system, excluded_user_inputs)
        if execution.get("isSubagent"):
            sub_name = str(execution.get("subagentName") or execution.get("agentName") or "subagent")
            for st in steps:
                st["agent_name"] = sub_name
                st["meta"]["is_subagent"] = True
        ordered.extend(steps)

    if ordered and all(step["_timestamp"] is not None for step in ordered):
        ordered.sort(key=lambda step: step["_timestamp"])

    if max_steps and len(ordered) > max_steps:
        ordered = ordered[:max_steps]

    events: List[Dict[str, Any]] = []
    for i, st in enumerate(ordered):
        event_id = f"{root_id}#s{i + 1}"
        if not goal and st["event_type"] == "user_input" and st["meta"]["source_refs"][0]["executionId"] == root_id:
            goal, goal_step = st["output"], event_id
        events.append({
            "event_id": event_id,
            "step_index": i,
            "agent_name": st["agent_name"],
            "event_type": st["event_type"],
            "input": st["input"],
            "belief": st["belief"],
            "output": st["output"],
            "error": st["error"],
            "status": st["status"],
            "parent_id": None,
            "artifacts": [],
            "meta": st["meta"],
        })

    root_exec = root.get("execution") or {}
    sub_count = sum(1 for n in execs if (n.get("execution") or {}).get("isSubagent"))
    return {
        "trace_id": root_id,
        "goal": goal,
        **({"goal_event_id": goal_step} if goal_step else {}),
        "metadata": {
            "step_semantics": "all_events",
            "source": "agent-insight trace bundle",
            **({"excluded_user_inputs": excluded_user_inputs} if excluded_user_inputs else {}),
            "provenance": {
                "format": fmt,
                "version": bundle.get("version"),
                "exportedAt": bundle.get("exportedAt"),
                "rootExecutionId": root_id,
                "framework": root_exec.get("framework"),
                "agentName": root_exec.get("agentName"),
                "model": root_exec.get("model"),
                "subagent_count": sub_count,
                "interaction_count": sum(
                    len((n.get("session") or {}).get("interactions") or []) for n in execs),
            },
        },
        "events": events,
    }


def main() -> int:
    ap = argparse.ArgumentParser(
        description="agent-insight trace bundle → 归一化 trajectory.json",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""例：
  python3 scripts/trace_bundle_to_trajectory.py bundle.json --out trajectory.json
  python3 scripts/trace_bundle_to_trajectory.py bundle.json --out t.json --goal "任务目标"
""")
    ap.add_argument("bundle", help="agent-insight 导出的 trace bundle JSON")
    ap.add_argument("--out", default="trajectory.json", help="输出路径（默认 trajectory.json）")
    ap.add_argument("--goal", default="", help="显式提供分析目标（默认使用根轨迹采集到的用户输入）")
    ap.add_argument("--keep-system", action="store_true", help="保留 system 消息为一个事件")
    ap.add_argument("--max-steps", type=int, default=0, help="截断到前 N 步（0 = 不限）")
    args = ap.parse_args()

    path = Path(args.bundle)
    if not path.exists():
        print(f"文件不存在：{path}", file=sys.stderr)
        return 1
    try:
        bundle = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"JSON 解析失败：{exc}", file=sys.stderr)
        return 1

    traj = convert(bundle, args.goal, args.keep_system, args.max_steps)
    if not traj["events"]:
        print("转换结果为空：该 bundle 里没有可用的 interaction。", file=sys.stderr)
        return 2
    if not traj["goal"]:
        print("[提示] 未采集到根轨迹用户输入。继续基于轨迹诊断，仅在有证据时判断需求违背。",
              file=sys.stderr)

    out = Path(args.out)
    out.write_text(json.dumps(traj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    from collections import Counter
    c = Counter(e["status"] for e in traj["events"])
    t = Counter(e["event_type"] for e in traj["events"])
    print(f"written: {out}  {len(traj['events'])} 个事件"
          f"（status: {dict(c)}；event_type: {dict(t)}）")
    print(f"trace_id: {traj['trace_id']}")
    print(f"goal: {traj['goal'][:80].splitlines()[0] if traj['goal'] else '(空)'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
