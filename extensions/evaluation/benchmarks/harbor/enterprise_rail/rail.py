"""JiuwenSwarm custom Rail for running authorized tools in a Harbor Trial."""

import asyncio
from contextvars import ContextVar
from copy import copy
from http.client import HTTPException
import json
import os
from pathlib import Path

from openjiuwen.core.foundation.tool.base import Tool
from openjiuwen.core.foundation.tool.schema import ToolOutput
from openjiuwen.core.runner import Runner
from openjiuwen.harness.prompts import PromptSection
from openjiuwen.harness.rails.base import DeepAgentRail

from .bridge import FAILURE, TOOLS, post, private_json, session_marker, workspace_directory


DIRECTORY_SECTION = "directory_boundaries"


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


class InsightHarborWorkspaceRail(DeepAgentRail):
    """Insight Benchmark sandbox binding with model-free preflight."""
    priority = -1000

    def init(self, agent):
        self.config = settings()
        self.tools = {}
        self.directory_prompt = ContextVar("insight_harbor_directory_prompt", default=None)

    def is_evaluation(self, ctx):
        return ctx.session is not None and session_marker(Path(self.config["state"]), ctx.session.get_session_id()).is_file()

    async def before_model_call(self, ctx):
        self.restore_directory_prompt()
        if not self.is_evaluation(ctx):
            return
        session = ctx.session.get_session_id()
        try:
            status = await asyncio.to_thread(post, self.config["url"], self.config["railToken"],
                                             "preflight", {"session": session}, 27)
            if status.get("verified") is True:
                self.set_directory_prompt(ctx.agent.system_prompt_builder, workspace_directory(status.get("cwd")))
                if isinstance(ctx.inputs.tools, list):
                    ctx.inputs.tools = [tool for tool in ctx.inputs.tools if tool.name in TOOLS]
                return
        except (OSError, HTTPException, ValueError, AttributeError):
            pass
        ctx.request_force_finish({"output": FAILURE, "error": FAILURE})

    def set_directory_prompt(self, builder, cwd):
        previous = builder.get_section(DIRECTORY_SECTION)
        section = copy(previous) if previous is not None else PromptSection(DIRECTORY_SECTION, {})
        path = json.dumps(cwd, ensure_ascii=False).replace("`", r"\u0060")
        section.content = {
            "cn": (
                "# Harbor 答题目录\n\n"
                f"- Bash 的默认工作目录和文件工具的相对路径基准为 `{path}`。\n"
                "- 工具在 Harbor 答题容器中运行。绝对路径应指向该容器中的文件。"
            ),
            "en": (
                "# Harbor task directory\n\n"
                f"- The default Bash working directory and base for relative file-tool paths is `{path}`.\n"
                "- Tools run in the Harbor task container. Absolute paths refer to files in that container."
            ),
        }
        builder.add_section(section)
        self.directory_prompt.set((builder, previous, section))

    def restore_directory_prompt(self):
        saved = self.directory_prompt.get()
        if saved is None:
            return
        self.directory_prompt.set(None)
        builder, previous, section = saved
        if builder.get_section(DIRECTORY_SECTION) is section:
            if previous is None:
                builder.remove_section(DIRECTORY_SECTION)
            else:
                builder.add_section(previous)

    async def after_model_call(self, ctx):
        self.restore_directory_prompt()

    async def on_model_exception(self, ctx):
        self.restore_directory_prompt()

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
        self.restore_directory_prompt()
        for (_, name), (manager, wrapped) in self.tools.items():
            if manager.get(name) is wrapped.card:
                manager.add_ability(wrapped.original.card, wrapped.original)
