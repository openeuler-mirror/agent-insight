#!/usr/bin/env python3
"""Bridge xiaoO plugin hooks to the agent-hook/v1 hook service.

xiaoO runs ``sh -c <command>`` for every hook, writes one JSON payload to stdin
and reads one JSON result from stdout, so each invocation is a new process. The
little state they share (bridge.ready sent, the root agent id, model feedback
already reported) lives in a locked file; rules, decisions and evidence stay in
the hook service.

Mapping (only the root agent; subagents pass through unchanged):
    *.Tool.*.pre       -> tool.before    allow | deny{reason}
    *.Tool.*.post      -> tool.after     accept | transform{modified_output} (text outcomes)
    *.Llm.complete.pre -> model.feedback for every tool result in the outgoing request
    *.Llm.complete.error -> provider.error

Failure rule (agent-hook/v1): when the service cannot be used, the hook returns
the neutral result and the failure is appended to reliability-bridge-errors.jsonl.

Standard library only: it runs inside arbitrary task images.
"""
import fcntl
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

DISCOVERY = "/tmp/reliability-hook.json"
STATE = os.environ.get("RELIABILITY_XIAOO_BRIDGE_STATE", "/tmp/reliability-xiaoo-bridge.json")
DEFAULT_LOGS = "/logs/agent"
# xiaoO shows a pre-hook denial to the model as this prefix plus the reason.
DENIED_PREFIX = "denied: permission denied: "
NEUTRAL = {"pre": {"result": "allow"}, "post": {"result": "accept"}, "error": {"result": "propagate"}}


def sha(text):
    """Fingerprint text exactly as the hook service and analysis do."""
    return hashlib.sha256(text.encode()).hexdigest()


def discover():
    """Endpoint, token and log directory of this trial's hook service."""
    if os.environ.get("AGENT_HOOK_ENDPOINT") and os.environ.get("AGENT_HOOK_TOKEN"):
        return {"endpoint": os.environ["AGENT_HOOK_ENDPOINT"], "token": os.environ["AGENT_HOOK_TOKEN"],
            "logs": os.environ.get("AGENT_HOOK_LOGS", DEFAULT_LOGS)}
    try:
        with open(DISCOVERY) as stream:
            found = json.load(stream)
        return {"endpoint": found["endpoint"], "token": found["token"], "logs": found.get("logs", DEFAULT_LOGS)}
    except (OSError, ValueError, KeyError) as error:
        return {"logs": DEFAULT_LOGS, "reason": f"discovery unreadable: {error}"}


def record_failure(logs, hook, call, reason):
    """Record an unusable hook service beside (never inside) hooks.jsonl."""
    line = json.dumps({"contract": "agent-hook/v1", "hook": hook, "tool": call.get("tool_name"),
        "call_id": call.get("call_id"), "reason": str(reason), "at": time.time()})
    try:
        os.makedirs(logs, exist_ok=True)
        with open(os.path.join(logs, "reliability-bridge-errors.jsonl"), "a") as stream:
            stream.write(line + "\n")
    except OSError:
        pass
    print(f"[reliability hook] service unavailable for {hook}; continuing without intervention: {reason}", file=sys.stderr)


def send(service, hook, call, payload):
    """POST one event with bounded retries; the request id makes retries replay the first decision."""
    body = json.dumps({"request_id": str(uuid.uuid4()), "hook": hook, "tool": call.get("tool_name"),
        "call_id": call.get("call_id"), "payload": payload}).encode()
    deadline, failure = time.monotonic() + 10, None
    for attempt in range(3):
        request = urllib.request.Request(service["endpoint"], data=body, method="POST", headers={
            "Content-Type": "application/json", "Authorization": f"Bearer {service['token']}", "Connection": "close"})
        try:
            with urllib.request.urlopen(request, timeout=max(1, deadline - time.monotonic())) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"Hook core rejected event: {error.code}") from error
        except (OSError, ValueError) as error:
            failure = error
        if attempt == 2 or time.monotonic() >= deadline:
            break
        time.sleep(0.025 * (attempt + 1))
    raise RuntimeError(f"Hook transport failed for {hook} after bounded retries: {failure}")


def emit(service, hook, call=None, payload=None):
    """Send an event; on any failure record it and behave as if the service said continue."""
    call = call or {}
    if "endpoint" not in service:
        record_failure(service["logs"], hook, call, service.get("reason", "missing per-run hook endpoint"))
        return {"action": "continue"}
    try:
        return send(service, hook, call, payload or {})
    except Exception as error:  # noqa: BLE001 - every failure follows the same rule
        record_failure(service["logs"], hook, call, error)
        return {"action": "continue"}


def agent_pid():
    """PID of the xiaoO process that spawned this hook (sh -c is in between)."""
    pid = os.getppid()
    for _ in range(8):
        try:
            with open(f"/proc/{pid}/comm") as stream:
                name = stream.read().strip()
            with open(f"/proc/{pid}/stat") as stream:
                parent = int(stream.read().rsplit(") ", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return None
        if name.startswith("xiaoo"):
            return pid
        pid = parent
    return None


class State:
    """Locked JSON state shared by the hook processes of one trial."""

    def __enter__(self):
        self.stream = open(STATE, "a+")
        fcntl.flock(self.stream, fcntl.LOCK_EX)
        self.stream.seek(0)
        text = self.stream.read()
        self.data = json.loads(text) if text.strip() else {"ready": False, "root": None, "feedback": []}
        return self

    def __exit__(self, *args):
        self.stream.seek(0)
        self.stream.truncate()
        json.dump(self.data, self.stream)
        self.stream.flush()
        fcntl.flock(self.stream, fcntl.LOCK_UN)
        self.stream.close()


def ensure_ready(service, state, agent):
    """Send bridge.ready once per trial and remember the root agent."""
    if state.data["ready"]:
        return
    state.data["root"] = agent
    state.data["ready"] = True
    emit(service, "bridge.ready", payload={"host": "xiaoo", "contract": "agent-hook/v1", "pid": agent_pid(),
        "scope": "root_agent_plugin_hooks; not_wire_transport"})


def tool_pre(service, payload):
    """Forward a tool call before it runs; an error decision denies it."""
    call = payload["call"]
    decision = emit(service, "tool.before", call, {"arguments": call.get("input") or {}})
    if decision.get("action") == "error":
        message = decision.get("message") or ""
        emit(service, "host.applied", call, {"intervention_id": decision.get("intervention_id"), "feedback_sha256": sha(message)})
        return {"result": "deny", "reason": message}
    return NEUTRAL["pre"]


def tool_post(service, payload):
    """Forward a tool result after it runs; only text outputs of successful calls can be replaced."""
    call, outcome = payload["call"], payload.get("outcome") or {}
    text = outcome.get("output") if outcome.get("type") == "success" and isinstance(outcome.get("output"), str) else None
    decision = emit(service, "tool.after", call, {"text": text})
    if decision.get("action") == "replace" and text is not None:
        replacement = decision["payload"]["text"]
        emit(service, "host.applied", call, {"intervention_id": decision.get("intervention_id"), "feedback_sha256": sha(replacement)})
        return {"result": "transform", "modified_output": replacement}
    return NEUTRAL["post"]


def llm_pre(service, state, payload):
    """Report each tool result in the outgoing model request once, by exact fingerprint."""
    tools = {}
    for message in (payload.get("request") or {}).get("messages") or []:
        for block in message.get("blocks") or []:
            if block.get("type") == "tool_use":
                tools[block.get("call_id")] = block.get("tool_name")
            elif block.get("type") == "tool_result" and isinstance(block.get("output"), str):
                text = block["output"]
                if block.get("is_error") and text.startswith(DENIED_PREFIX):
                    text = text[len(DENIED_PREFIX):]
                call = {"call_id": block.get("call_id"), "tool_name": tools.get(block.get("call_id"))}
                identity = json.dumps([call["tool_name"], call["call_id"], sha(text)])
                if identity in state.data["feedback"]:
                    continue
                emit(service, "model.feedback", call, {"feedback_sha256": sha(text), "scope": "pre_provider_message_hook"})
                state.data["feedback"].append(identity)
    return NEUTRAL["pre"]


def main():
    """Handle one hook invocation; always print a valid result and exit 0."""
    payload = json.load(sys.stdin)
    stage = payload.get("stage")
    family = (payload.get("hooker") or {}).get("hook_point", "...").split(".")[1]
    agent = (payload.get("hooker") or {}).get("agent_id")
    result = NEUTRAL.get(stage, {"result": "allow"})
    service = discover()
    with State() as state:
        ensure_ready(service, state, agent)
        if agent != state.data["root"]:
            pass
        elif family == "Tool" and stage == "pre":
            result = tool_pre(service, payload)
        elif family == "Tool" and stage == "post":
            result = tool_post(service, payload)
        elif family == "Llm" and stage == "pre":
            result = llm_pre(service, state, payload)
        elif family == "Llm" and stage == "error":
            error = payload.get("error") or {}
            emit(service, "provider.error", {}, {"name": str(error.get("type", "")), "message": str(error.get("message", "")),
                "status_code": error.get("status")})
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001 - xiaoO must always get a valid result
        record_failure(discover()["logs"], "bridge", {}, f"bridge error: {error!r}")
        print(json.dumps({"result": "allow"}))
        sys.exit(0)
