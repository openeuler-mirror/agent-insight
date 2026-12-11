"""JiuwenSwarm custom Rail for running authorized tools in a Harbor Trial."""

import asyncio
from hashlib import sha256
from http.client import HTTPException
import os
from pathlib import Path
from uuid import uuid4

from openjiuwen.core.foundation.llm import ToolMessage
from openjiuwen.core.foundation.tool.base import Tool
from openjiuwen.core.foundation.tool.schema import ToolOutput
from openjiuwen.core.runner import Runner
from openjiuwen.harness.rails.base import DeepAgentRail

from .bridge import (
    FAILURE, HOOK_PREFIX, OPERATION_WAIT_SECONDS, RELIABILITY_VERSION, TOOLS, post, private_json, session_marker,
)

# Hook events and tool responses use the same Trial queue and can wait behind a shell call.
RELAY_READ_TIMEOUT = OPERATION_WAIT_SECONDS + 3

RELIABILITY_SESSION = "insight_harbor_reliability_session"
PENDING_FEEDBACK = "insight_harbor_pending_feedback"
OBSERVED_CALLS = "insight_harbor_observed_calls"
STDOUT, STDERR = "\nStdout: ", "\n\nStderr: "


def field(item, name):
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


def feedback_view(tool, text):
    """Leave the shell command and exit metadata intact when rewriting its stdout."""
    if tool == "bash" and text.startswith("Command: ") and STDOUT in text and STDERR in text:
        prefix, output = text.split(STDOUT, 1)
        output, suffix = output.rsplit(STDERR, 1)
        return prefix + STDOUT, output, STDERR + suffix
    return "", text, ""


def fingerprint(text):
    return sha256(text.encode()).hexdigest()



def settings():
    path = Path(os.environ.get("INSIGHT_HARBOR_RAIL_CONFIG", "~/.jiuwenswarm/insight-harbor-rail.json")).expanduser()
    return private_json(path)


class HarborTool(Tool):
    accepts_tool_callback_context = True

    def __init__(self, original, config):
        super().__init__(original.card.model_copy(deep=True))
        self.original = original
        self.config = config

    async def invoke(self, inputs, **kwargs):
        session = kwargs["session"].get_session_id()
        ctx = kwargs.pop("_tool_callback_context", None)
        if not session_marker(Path(self.config["state"]), session).is_file():
            return await self.original.invoke(inputs, **kwargs)
        call = getattr(getattr(ctx.inputs, "tool_call", None), "id", None) if ctx else None
        if not call:
            return ToolOutput(success=False, error=FAILURE)
        body = {"session": session, "call": str(call), "tool": self.card.name, "args": inputs}
        for attempt in range(2):
            try:
                result = await asyncio.to_thread(post, self.config["url"], self.config["railToken"], "invoke", body, RELAY_READ_TIMEOUT)
                return ToolOutput.model_validate(result)
            except (OSError, HTTPException, ValueError):
                if attempt == 0:
                    await asyncio.sleep(0.15)
        return ToolOutput(success=False, error=FAILURE)

    async def stream(self, inputs, **kwargs):
        yield await self.invoke(inputs, **kwargs)

    def render_for_llm(self, output):
        return self.original.render_for_llm(output)


class InsightHarborPreflightRail(DeepAgentRail):
    """Insight Benchmark sandbox binding with model-free preflight."""
    priority = -1000

    def init(self, agent):
        self.config = settings()
        self.tools = {}

    def is_evaluation(self, ctx):
        return ctx.session is not None and session_marker(Path(self.config["state"]), ctx.session.get_session_id()).is_file()

    def is_reliable(self, ctx):
        return ctx.session is not None and ctx.extra.get(RELIABILITY_SESSION) == ctx.session.get_session_id()

    async def hook(self, ctx, name, *, tool=None, call_id=None, payload=None):
        """Relay a bounded hook request using the same operation ID if delivery is retried."""
        body = {"session": ctx.session.get_session_id(), "call": HOOK_PREFIX + uuid4().hex,
                "event": {"hook": name, "tool": tool, "call_id": call_id, "payload": payload or {}}}
        for attempt in range(2):
            try:
                return await asyncio.to_thread(post, self.config["url"], self.config["railToken"], "hook", body, RELAY_READ_TIMEOUT)
            except (OSError, HTTPException, ValueError):
                if attempt == 0:
                    await asyncio.sleep(0.15)
        ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
        return {}

    async def applied(self, ctx, call, tool, decision, text):
        """Record the changed result and verify its fingerprint against the next model request."""
        digest = fingerprint(text)
        await self.hook(ctx, "host.applied", tool=tool, call_id=call,
                        payload={"intervention_id": decision["intervention_id"], "feedback_sha256": digest})
        ctx.extra.setdefault(PENDING_FEEDBACK, {})[call] = (tool, digest)

    async def before_model_call(self, ctx):
        if not self.is_evaluation(ctx):
            return
        session = ctx.session.get_session_id()
        try:
            status = await asyncio.to_thread(post, self.config["url"], self.config["railToken"],
                                             "preflight", {"session": session,
                                                           "reliabilityVersion": RELIABILITY_VERSION}, 27)
            if status.get("verified") is True:
                if status.get("reliability") is True:
                    ctx.extra[RELIABILITY_SESSION] = session
                    # Parallel tool callbacks receive a shallow copy of the model callback's extra.
                    ctx.extra.setdefault(PENDING_FEEDBACK, {})
                if isinstance(ctx.inputs.tools, list):
                    ctx.inputs.tools = [tool for tool in ctx.inputs.tools if tool.name in TOOLS]
                return
        except (OSError, HTTPException, ValueError):
            pass
        ctx.request_force_finish({"output": FAILURE, "error": FAILURE})

    async def before_tool_call(self, ctx):
        if not self.is_evaluation(ctx):
            return
        name = ctx.inputs.tool_name
        if name not in TOOLS:
            ctx.request_force_finish({"output": "HARBOR_TOOL_UNAVAILABLE", "error": "HARBOR_TOOL_UNAVAILABLE"})
            return
        manager = ctx.agent.ability_manager
        card = manager.get(name)
        original = Runner.resource_mgr.get_tool(tool_id=card.id or card.name) if card else None
        if not isinstance(original, HarborTool):
            if original is None:
                ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
                return
            wrapped = HarborTool(original, self.config)
            if not manager.add_ability(wrapped.card, wrapped).added:
                ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
                return
            self.tools[id(manager), name] = (manager, wrapped)
        if not self.is_reliable(ctx) or ctx.has_force_finish_request:
            return
        call = field(ctx.inputs.tool_call, "id")
        if not call:
            ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
            return
        if ctx.extra.get("_skip_tool") or ctx.extra.get("_skip_tool_calls", {}).get(call):
            return
        ctx.extra.setdefault(OBSERVED_CALLS, set()).add(call)
        decision = await self.hook(ctx, "tool.before", tool=name, call_id=call)
        if decision.get("action") == "error":
            message = decision["message"]
            # Parallel tool calls share ctx.extra, so skip only the selected call.
            ctx.extra.setdefault("_skip_tool_calls", {})[call] = True
            ctx.inputs.tool_result = ToolOutput(success=False, error=message)
            ctx.inputs.tool_msg = ToolMessage(content=message, tool_call_id=call)
            await self.applied(ctx, call, name, decision, message)

    async def after_tool_call(self, ctx):
        result = ctx.inputs.tool_result
        if field(result, "error") == FAILURE:
            ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
            return
        if not self.is_reliable(ctx):
            return
        name = ctx.inputs.tool_name
        call = field(ctx.inputs.tool_call, "id")
        if (name not in TOOLS or call not in ctx.extra.get(OBSERVED_CALLS, ())
                or call in ctx.extra.get(PENDING_FEEDBACK, {})):
            return
        message = ctx.inputs.tool_msg
        content = field(message, "content")
        view = feedback_view(name, content) if isinstance(content, str) and field(result, "success") is not False else None
        decision = await self.hook(ctx, "tool.after", tool=name, call_id=call,
                                   payload={"text": view[1] if view else None})
        if view and decision.get("action") == "replace":
            prefix, _, suffix = view
            replacement = decision["payload"]["text"]
            message.content = prefix + replacement + suffix
            await self.applied(ctx, call, name, decision, replacement)

    async def after_model_call(self, ctx):
        """Check the actual provider window, after context processing can trim tool messages."""
        if not self.is_reliable(ctx) or ctx.inputs.response is None:
            return
        pending = ctx.extra[PENDING_FEEDBACK]
        for message in ctx.inputs.messages or []:
            call = field(message, "tool_call_id")
            content = field(message, "content")
            if call not in pending or field(message, "role") != "tool" or not isinstance(content, str):
                continue
            tool, digest = pending[call]
            if fingerprint(feedback_view(tool, content)[1]) == digest:
                await self.hook(ctx, "model.feedback", tool=tool, call_id=call,
                                payload={"feedback_sha256": digest, "scope": "provider_message_window"})
                del pending[call]
        pending.clear()

    async def on_model_exception(self, ctx):
        if self.is_reliable(ctx):
            await self.hook(ctx, "provider.error", payload={"name": type(ctx.exception).__name__})

    def uninit(self, agent):
        for (_, name), (manager, wrapped) in self.tools.items():
            if manager.get(name) is wrapped.card:
                manager.add_ability(wrapped.original.card, wrapped.original)
