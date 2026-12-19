#!/usr/bin/env python3
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
# Licensed under the Apache License, Version 2.0.

"""Collect xiaoO lifecycle hooks and send a completed session as OTLP/HTTP JSON."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

HOOKS = {
    "chat_received": "*.Chat.message.received",
    "llm_complete_pre": "*.Llm.complete.pre",
    "llm_complete_post": "*.Llm.complete.post",
    "tool_pre": "*.Tool.*.pre",
    "tool_post": "*.Tool.*.post",
    "session_state": "*.Session.lifecycle.state",
}
MAX_EVENTS = 256
MAX_INPUT = 1024 * 1024
MAX_TEXT = 2048
RETENTION_SECONDS = 24 * 60 * 60


def digest(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def mapping(value):
    return value if isinstance(value, dict) else {}


def text(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False)
    return value[:MAX_TEXT]


def span(trace, identity, name, started, ended, values, parent=None, code=1):
    types = {bool: "boolValue", int: "intValue", str: "stringValue"}
    attributes = [
        {"key": key, "value": {types[type(value)]: str(value) if type(value) is int else value}}
        for key, value in values.items() if type(value) in types and value != ""
    ]
    result = {
        "traceId": trace, "spanId": identity, "name": name,
        "startTimeUnixNano": str(started), "endTimeUnixNano": str(max(started, ended)),
        "attributes": attributes, "status": {"code": code},
    }
    if parent:
        result["parentSpanId"] = parent
    return result


def connect_session(sessions, agent, native_trace):
    bound = [session for session in sessions.values() if session["traces"].get(native_trace) == agent]
    if len(bound) == 1:
        return bound[0]
    candidates = [session for session in sessions.values() if agent in session["agents"]]
    if len(candidates) == 1:
        candidates[0]["traces"][native_trace] = agent
        return candidates[0]
    return None


def agent_identity(session, agent):
    return digest(session["turn"], "agent", agent)[:16]


def finish_session(session_id, session, now, outcome):
    if not session["spans"]:
        return None
    trace = digest("xiaoo", session_id)[:32]
    main = session["root"]
    agents = []
    for key, item in session["agents"].items():
        child = key != main
        spawn = session["children"].get(key, {})
        agent = spawn.get("label") or key
        start_span = spawn.get("span")
        parent = (start_span if start_span in session["spans"] else agent_identity(session, main)) if child else None
        values = {
            "gen_ai.operation.name": "invoke_agent", "agent.name": agent, "agent.id": key,
            "gen_ai.conversation.id": session_id, "input": item["input"], "output": item.get("output", ""),
        }
        if not child:
            values["agent_insight.session_turn"] = True
        code = (1 if item.get("completed") else 0) if child else (1 if outcome in ("", "complete", "success") else 2)
        agents.append(span(trace, agent_identity(session, key), agent, item["start"], item["end"] if child else now,
                           values, parent, code))
    return {"resourceSpans": [{
        "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "xiaoo"}}]},
        "scopeSpans": [{"scope": {"name": "agent-insight.xiaoo"}, "spans": agents + list(session["spans"].values())}],
    }]}


def collect(sessions, kind, payload, now, model):
    agent = text(mapping(payload.get("hooker")).get("agent_id") or payload.get("agent_id") or payload.get("agent"))
    session_id = text(payload.get("session_id"))
    if kind == "chat_received" and session_id and agent:
        if session_id not in sessions and len(sessions) >= 16:
            sessions.pop(next(iter(sessions)))
        session = sessions.setdefault(session_id, {"root": agent, "turn": digest(session_id, str(now)), "agents": {}, "children": {}, "traces": {}, "spans": {}})
        blocks = mapping(payload.get("message")).get("blocks") or []
        prompt = text("\n".join(text(mapping(item).get("text")) for item in blocks)) if isinstance(blocks, list) else ""
        if agent in session["agents"] or len(session["agents"]) < 32:
            session["agents"].setdefault(agent, {"start": now, "end": now, "input": prompt})
        return None
    if kind == "session_state":
        state = payload.get("state")
        if state in ("idle", "closed", "force_closed", "destroyed") and session_id in sessions and (
            not agent or agent == sessions[session_id]["root"]
        ):
            outcome = "force_closed" if state == "force_closed" else text(payload.get("outcome"))
            return finish_session(session_id, sessions.pop(session_id), now, outcome)
        return None

    meta = mapping(payload.get("metadata"))
    native_trace = text(meta.get("trace_id"))
    native_span = text(meta.get("span_id"))
    if not agent or not native_trace or not native_span:
        return None
    session = connect_session(sessions, agent, native_trace)
    if session is None:
        return None
    identity = digest(native_trace, native_span)[:16]
    if identity in session["spans"]:
        return None

    # A model post references its pre span. Parallel tool hooks can have unrelated
    # parents, so pair those by the tool call ID instead.
    operation, phase = kind.rsplit("_", 1)
    call_id = text(mapping(payload.get("call")).get("call_id")) if operation == "tool" else ""
    reference = native_span if phase == "pre" else text(meta.get("parent_span_id")) or native_span
    timing_key = digest(agent, native_trace, operation, call_id or reference)
    starts = session.setdefault("starts", {})
    if phase == "pre":
        if len(starts) < MAX_EVENTS:
            starts.setdefault(timing_key, now)
        return None
    started = min(starts.pop(timing_key, now), now)
    session_id = next(key for key, value in sessions.items() if value is session)
    trace_id = digest("xiaoo", session_id)[:32]
    item = session["agents"][agent]
    item["end"] = now
    values = {"gen_ai.conversation.id": session_id}
    code = 1
    if kind == "llm_complete_post":
        message = mapping(mapping(payload.get("response")).get("message"))
        output = text(message.get("text"))
        if output:
            item["output"] = output
        if message.get("stop_reason") == "end_turn":
            item["completed"] = True
        usage = mapping(message.get("usage"))
        values.update({
            "gen_ai.operation.name": "chat", "gen_ai.request.model": model, "output": output,
            "gen_ai.usage.input_tokens": usage.get("prompt_tokens"),
            "gen_ai.usage.output_tokens": usage.get("completion_tokens"),
        })
        name = "chat " + model
    else:
        call = mapping(payload.get("call"))
        outcome = mapping(payload.get("outcome"))
        name = text(call.get("tool_name"))
        if not name:
            return None
        raw_output = outcome.get("output")
        code = 1 if outcome.get("type") == "success" else 2
        values.update({
            "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name,
            "gen_ai.tool.call.id": call_id, "input": text(call.get("input")), "output": text(raw_output),
            "tool.status": "success" if code == 1 else "error",
        })
        # The display field is truncated. Preserve proof of the complete Skill output.
        if name == "skill" and code == 1 and isinstance(raw_output, str):
            values["agent_insight.skill.output_sha256"] = hashlib.sha256(raw_output.strip().encode()).hexdigest()
        if name == "spawn_subagent" and code == 1:
            try:
                result = mapping(json.loads(raw_output)) if isinstance(raw_output, str) else mapping(raw_output)
                child = text(result.get("agent_id"))
                if child:
                    session["children"][child] = {"span": identity, "label": text(mapping(call.get("input")).get("description"))}
            except ValueError:
                pass
    if len(session["spans"]) < MAX_EVENTS:
        session["spans"][identity] = span(trace_id, identity, name, started, now, values,
                                          agent_identity(session, agent), code)
    return None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def validated_destination(endpoint, token):
    if not isinstance(endpoint, str) or not isinstance(token, str):
        return None
    url = urlsplit(endpoint)
    if not token or not re.fullmatch(r"[!-~]{1,4096}", token) or url.username or url.password or url.query or url.fragment:
        return None
    if not url.hostname or url.scheme not in ("http", "https"):
        return None
    if not url.path.endswith("/v1/traces"):
        return None
    return endpoint, token


def connection_path():
    return Path(__file__).resolve().with_name("connection.json")


def destination():
    endpoint = os.environ.get("AGENT_INSIGHT_OTLP_TRACES_URL")
    token = os.environ.get("AGENT_INSIGHT_CAPTURE_TOKEN")
    if endpoint is None and token is None and connection_path().is_file():
        stored = mapping(json.loads(connection_path().read_text()))
        endpoint, token = stored.get("endpoint"), stored.get("token")
    return validated_destination(endpoint, token)


def atomic_write(path, body):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        handle.write(body)
        temporary = Path(handle.name)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def process_key():
    pid = os.getppid()
    try:
        started = Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[19]
    except (OSError, IndexError):
        started = subprocess.check_output(["ps", "-p", str(pid), "-o", "lstart="], text=True, timeout=2).strip()
    return digest(pid, started)


def upload_one(pending, endpoint, token):
    with (pending / ".upload").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        queues = sorted(pending.glob("*.json"), key=lambda path: path.stat().st_mtime)
        oldest = time.time() - RETENTION_SECONDS
        for path in queues:
            if path.stat().st_mtime < oldest:
                path.unlink(missing_ok=True)
        queues = [path for path in queues if path.exists()]
        for path in queues[:-16]:
            path.unlink(missing_ok=True)
        for path in queues[-16:][:2]:
            body = path.read_bytes()
            request = Request(endpoint, data=body, method="POST", headers={
                "Authorization": "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": path.stem,
            })
            try:
                with build_opener(NoRedirect).open(request, timeout=3) as response:
                    if 200 <= response.status < 300:
                        path.unlink(missing_ok=True)
            except (OSError, URLError, ValueError):
                print("XIAOO_OTLP_UPLOAD_FAILED", file=sys.stderr)
                return


def record(kind, payload, endpoint, token):
    installed = connection_path()
    base = Path(os.environ.get("AGENT_INSIGHT_HOME") or (
        installed.parent.parent if installed.is_file() else Path.home() / ".agent-insight"
    ))
    root = base / "xiaoo-otlp" / digest(endpoint, token)[:24]
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    file = root / ("state-" + process_key() + ".json")
    with (root / ".state").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        sessions = json.loads(file.read_text()) if file.exists() else {}
        snapshot = collect(sessions, kind, payload, time.time_ns(), os.environ.get("AGENT_INSIGHT_XIAOO_MODEL", "unknown"))
        if snapshot:
            pending = root / "pending"
            pending.mkdir(mode=0o700, exist_ok=True)
            body = json.dumps(snapshot, ensure_ascii=False).encode()
            atomic_write(pending / (hashlib.sha256(body).hexdigest() + ".json"), body)
        if sessions:
            atomic_write(file, json.dumps(sessions, ensure_ascii=False).encode())
        else:
            file.unlink(missing_ok=True)
        if kind == "session_state":
            oldest = time.time() - RETENTION_SECONDS
            for abandoned in root.glob("state-*.json"):
                if abandoned.stat().st_mtime < oldest:
                    abandoned.unlink(missing_ok=True)
    if kind == "session_state" and (root / "pending").is_dir():
        upload_one(root / "pending", endpoint, token)


def hook_manifest(collector):
    return [{
        "id": "agent_insight_xiaoo_" + label, "hook_point": hook,
        "command": "exec " + shlex.join([sys.executable, str(collector), label]),
    } for label, hook in HOOKS.items()]


def main():
    kind = sys.argv[1] if len(sys.argv) == 2 else ""
    if kind == "manifest":
        print(json.dumps(hook_manifest(Path(__file__).resolve()), indent=2))
        return
    try:
        target = destination()
        if kind in HOOKS and target:
            data = sys.stdin.buffer.read(MAX_INPUT + 1)
            if len(data) <= MAX_INPUT:
                record(kind, mapping(json.loads(data)), *target)
    except (OSError, ValueError, subprocess.SubprocessError):
        print("XIAOO_OTLP_COLLECTION_FAILED", file=sys.stderr)
    # xiaoO denies tool calls if the pre-hook returns the post-hook response.
    result = {"session_state": "ack", "tool_pre": "allow"}.get(kind, "accept")
    print(json.dumps({"result": result}))


if __name__ == "__main__":
    main()
