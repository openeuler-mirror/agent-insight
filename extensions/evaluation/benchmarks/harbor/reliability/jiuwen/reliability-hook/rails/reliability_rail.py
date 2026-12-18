"""Bridge JiuwenSwarm tool calls and model requests to the agent-hook/v1 hook service.

Loaded as a native JiuwenSwarm plugin Rail (``plugin_names`` of ``chat.send``) in
the AgentServer process, so state lives on the Rail instance; rules, decisions
and evidence stay in the hook service.

Mapping (the agent this Rail is mounted on):
    before_tool_call   -> tool.before     continue | error{message}: the call is skipped and the
                                          model reads the message; the turn goes on
    after_tool_call    -> tool.after      continue | replace{text} on the text the model reads
    before_model_call  -> model.feedback  for every tool result in the outgoing request
    on_model_exception -> provider.error

JiuwenSwarm's ``bash`` tool frames its result as
``Command: …\\nStdout: …\\n\\nStderr: …\\nExit Code: …``; the hook sees and replaces only
the Stdout part, so a tool-output perturbation acts on what the command printed.
The same view is fingerprinted for host.applied and model.feedback.

``bridge.ready`` reports the PID of the Harbor adapter's ``gateway_run.py``, the
root of the Gateway and AgentServer process tree, for the watchdog.

Failure rule (agent-hook/v1): when the service cannot be used, the call is
allowed unchanged and the failure is appended to reliability-bridge-errors.jsonl.
"""
import asyncio
import hashlib
import json
import os
import sys
import time
from typing import Any
import urllib.error
import urllib.request
import uuid

from openjiuwen.core.foundation.llm import ToolMessage
from openjiuwen.harness.rails.base import DeepAgentRail

DISCOVERY = "/tmp/reliability-hook.json"
DEFAULT_LOGS = "/logs/agent"
RUNNER = "gateway_run.py"
STDOUT, STDERR = "\nStdout: ", "\n\nStderr: "


def sha(text):
    """Fingerprint text exactly as the hook service and analysis do."""
    return hashlib.sha256(text.encode()).hexdigest()


def discover():
    """Endpoint, token and log directory of this trial's hook service."""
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


def runner_pid():
    """PID of the adapter's gateway_run.py above this AgentServer process, or None."""
    pid = os.getpid()
    for _ in range(10):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as stream:
                command = stream.read().replace(b"\0", b" ").decode(errors="replace")
            with open(f"/proc/{pid}/stat") as stream:
                parent = int(stream.read().rsplit(") ", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return None
        if RUNNER in command:
            return pid
        if parent <= 1:
            return None
        pid = parent
    return None


def view(tool, text):
    """Split a tool result into ``(prefix, hooked text, suffix)``; only bash Stdout is unwrapped."""
    if tool == "bash" and text.startswith("Command: ") and STDOUT in text and STDERR in text:
        head, rest = text.split(STDOUT, 1)
        output, tail = rest.rsplit(STDERR, 1)
        return head + STDOUT, output, STDERR + tail
    return "", text, ""


def field(item, name):
    """Read a field of a message or tool call that may be an object or a mapping."""
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


def arguments(raw):
    """Tool arguments as a mapping (JiuwenSwarm may pass a JSON string)."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return {"raw": raw}
    return raw if isinstance(raw, dict) else {}


def succeeded(result):
    """Whether a tool result reports success (a mapping or an object with ``success``)."""
    value = field(result, "success") if result is not None else None
    return value is not False


class ReliabilityHookRail(DeepAgentRail):
    """agent-hook/v1 bridge for JiuwenSwarm, mounted as a native plugin Rail."""

    # Runs after rails that rewrite tool results, so the model reads what the hook decided.
    priority = 5

    def __init__(self) -> None:
        super().__init__()
        self.agent: Any | None = None
        self.service = None
        self.ready = False
        self.denied = set()
        self.feedback = set()

    def init(self, agent: Any) -> None:
        """Keep the agent this Rail is mounted on; nothing is written here."""
        self.agent = agent

    def uninit(self, agent: Any) -> None:
        """Drop the agent reference."""
        self.agent = None

    def post(self, hook, call=None, payload=None):
        """Send one event synchronously; on any failure record it and behave as if the service said continue."""
        call = call or {}
        if self.service is None:
            self.service = discover()
        if "endpoint" not in self.service:
            record_failure(self.service["logs"], hook, call, self.service.get("reason", "missing per-run hook endpoint"))
            return {"action": "continue"}
        try:
            return send(self.service, hook, call, payload or {})
        except Exception as error:  # noqa: BLE001 - every failure follows the same rule
            record_failure(self.service["logs"], hook, call, error)
            return {"action": "continue"}

    async def emit(self, hook, call=None, payload=None):
        """Send one event off the event loop; failures behave as if the service said continue."""
        return await asyncio.to_thread(self.post, hook, call, payload)

    async def ensure_ready(self):
        """Send bridge.ready once, with the root PID of the JiuwenSwarm process tree."""
        if self.ready:
            return
        self.ready = True
        await self.emit("bridge.ready", payload={"host": "jiuwenswarm", "contract": "agent-hook/v1", "pid": runner_pid(),
            "scope": "main_agent_rail; not_wire_transport"})

    async def before_invoke(self, ctx) -> None:
        """Announce the bridge when the turn starts."""
        await self.ensure_ready()

    async def before_tool_call(self, ctx) -> None:
        """Forward a tool call before it runs; an error decision skips it and gives the model the message."""
        await self.ensure_ready()
        call = {"tool_name": ctx.inputs.tool_name, "call_id": field(ctx.inputs.tool_call, "id")}
        decision = await self.emit("tool.before", call, {"arguments": arguments(ctx.inputs.tool_args)})
        if decision.get("action") != "error":
            return
        message = decision.get("message") or ""
        ctx.extra["_skip_tool"] = True
        ctx.inputs.tool_result = {"success": False, "error": message}
        ctx.inputs.tool_msg = ToolMessage(content=message, tool_call_id=call["call_id"])
        self.denied.add(call["call_id"])
        await self.emit("host.applied", call, {"intervention_id": decision.get("intervention_id"),
            "feedback_sha256": sha(message)})

    async def after_tool_call(self, ctx) -> None:
        """Forward a successful text result; a replace decision rewrites the text the model reads."""
        call = {"tool_name": ctx.inputs.tool_name, "call_id": field(ctx.inputs.tool_call, "id")}
        if call["call_id"] in self.denied or ctx.extra.get("_skip_tool"):
            return
        message = ctx.inputs.tool_msg
        content = field(message, "content") if message is not None else None
        text = None
        if isinstance(content, str) and succeeded(ctx.inputs.tool_result):
            prefix, text, suffix = view(call["tool_name"], content)
        decision = await self.emit("tool.after", call, {"text": text})
        if decision.get("action") == "replace" and text is not None:
            replacement = decision["payload"]["text"]
            message.content = prefix + replacement + suffix
            await self.emit("host.applied", call, {"intervention_id": decision.get("intervention_id"),
                "feedback_sha256": sha(replacement)})

    async def before_model_call(self, ctx) -> None:
        """Report each tool result in the outgoing model request once, by exact fingerprint."""
        await self.ensure_ready()
        names = {}
        for message in getattr(ctx.inputs, "messages", None) or []:
            for tool_call in field(message, "tool_calls") or []:
                names[field(tool_call, "id")] = field(tool_call, "name")
            content = field(message, "content")
            if field(message, "role") != "tool" or not isinstance(content, str):
                continue
            call = {"call_id": field(message, "tool_call_id")}
            call["tool_name"] = names.get(call["call_id"])
            text = view(call["tool_name"], content)[1]
            identity = (call["tool_name"], call["call_id"], sha(text))
            if identity in self.feedback:
                continue
            self.feedback.add(identity)
            await self.emit("model.feedback", call, {"feedback_sha256": sha(text), "scope": "pre_provider_message_hook"})

    async def on_model_exception(self, ctx) -> None:
        """Report a model provider failure."""
        error = getattr(ctx, "exception", None) or getattr(ctx.inputs, "exception", None)
        await self.emit("provider.error", {}, {"name": type(error).__name__ if error else "", "message": str(error or ""),
            "status_code": getattr(error, "status_code", None)})
