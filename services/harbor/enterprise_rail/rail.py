"""JiuwenSwarm custom Rail for running authorized tools in a Harbor Trial."""

import asyncio
from http.client import HTTPException
import os
from pathlib import Path

from openjiuwen.core.foundation.tool.base import Tool
from openjiuwen.core.foundation.tool.schema import ToolOutput
from openjiuwen.core.runner import Runner
from openjiuwen.harness.rails.base import DeepAgentRail

from .bridge import FAILURE, TOOLS, post, private_json, session_marker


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
                result = await asyncio.to_thread(post, self.config["url"], self.config["railToken"], "invoke", body, 58)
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

    async def before_model_call(self, ctx):
        if not self.is_evaluation(ctx):
            return
        session = ctx.session.get_session_id()
        try:
            status = await asyncio.to_thread(post, self.config["url"], self.config["railToken"],
                                             "preflight", {"session": session}, 27)
            if status.get("verified") is True:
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
        if isinstance(original, HarborTool):
            return
        if original is None:
            ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
            return
        wrapped = HarborTool(original, self.config)
        result = manager.add_ability(wrapped.card, wrapped)
        if not result.added:
            ctx.request_force_finish({"output": FAILURE, "error": FAILURE})
            return
        self.tools[id(manager), name] = (manager, wrapped)

    async def after_tool_call(self, ctx):
        if getattr(ctx.inputs.tool_result, "error", None) == FAILURE:
            ctx.request_force_finish({"output": FAILURE, "error": FAILURE})

    def uninit(self, agent):
        for (_, name), (manager, wrapped) in self.tools.items():
            if manager.get(name) is wrapped.card:
                manager.add_ability(wrapped.original.card, wrapped.original)
