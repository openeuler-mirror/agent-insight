"""Run JiuwenSwarm and its native tools in the Harbor task sandbox."""
import json
import os
from pathlib import Path
import shlex
from typing import Literal

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.models.model_api_format import ModelApiFormat

from harness_cache import JIUWEN_AGENT, JIUWEN_IMPORT_CHECK

ADAPTER_DIR = "/installed-agent/jiuwenswarm"
VERSION_CHECK = "from importlib.metadata import version; print(version('workswarm'))"
EXTENSION_FILES = ("extension.py", "extension.yaml")


def extension_directory():
    script = Path(__file__).resolve()
    adjacent = script.parent / "jiuwen_extension"
    if adjacent.is_dir():
        return adjacent
    source = script.parent / "../../../observation/agent-runtimes/jiuwen"
    return source.resolve() if source.is_dir() else script.parent / "../../scripts/jiuwen_extension"


class JiuwenOptions(InstalledAgentOptions):
    # Harbor validates the Job before its plugin prepares the runtime for each sandbox.
    runtime_venv: str | None = None
    runtime_source: Literal["client-installation", "linux-cache"] | None = None


class JiuwenSwarm(BaseInstalledAgent):
    options_model = JiuwenOptions
    capabilities = AgentCapabilities(base_url=True)
    reliability_bridge: str | None = None
    MODEL_CONNECTION = ModelConnectionSpec(
        default_provider="openai",
        agent_provider_access=ProviderAccess(api_key_candidate_names=["JIUWEN_MODEL_API_KEY"]),
        supported_api_formats=[ModelApiFormat.OPENAI_CHAT_COMPLETIONS, ModelApiFormat.ANTHROPIC_MESSAGES],
        default_api_format_by_provider={
            "anthropic": ModelApiFormat.ANTHROPIC_MESSAGES,
            "default": ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
        },
    )

    @staticmethod
    def name():
        return JIUWEN_AGENT

    def get_version_command(self):
        bin_dir = shlex.quote(f"{self.options.runtime_venv}/bin")
        check = shlex.quote(JIUWEN_IMPORT_CHECK + VERSION_CHECK)
        return f"test -x {bin_dir}/jiuwenswarm-process && PYTHONDONTWRITEBYTECODE=1 {bin_dir}/python -c {check}"

    async def install(self, environment):
        if not self.options.runtime_venv or self.options.runtime_source is None:
            raise RuntimeError("题目沙箱缺少已准备的 JiuwenSwarm 运行时")
        if not self.options.version or await self._detect_version(environment) != self.options.version:
            raise RuntimeError(f"题目沙箱无法运行客户端 JiuwenSwarm {self.options.version}，请检查挂载、解释器和原生依赖")

    async def configure(self, environment):
        if self.skills_dir or self.mcp_servers:
            raise ValueError("This JiuwenSwarm adapter does not provision task-supplied skills or MCP servers")
        source = extension_directory()
        extension = f"{ADAPTER_DIR}/extensions/agent-insight-observability"
        prepared = await self.exec_as_root(environment, command=f"mkdir -p {extension}")
        if prepared.return_code != 0:
            raise RuntimeError("Could not create the JiuwenSwarm extension directory")
        for name in EXTENSION_FILES:
            await environment.upload_file(source / name, f"{extension}/{name}")
        await environment.upload_file(Path(__file__).with_name("jiuwen_trace.py"), f"{ADAPTER_DIR}/jiuwen_trace.py")
        await environment.upload_file(Path(__file__).with_name("jiuwen_sandbox.py"), f"{ADAPTER_DIR}/run.py")

    @with_prompt_template
    async def run(self, instruction, environment, context):
        connection = self.model_connection
        use_host_model = bool(os.environ.get("INSIGHT_HARBOR_MODEL_CONFIG"))
        model = self.model_name if use_host_model else connection.model_id
        if connection.model_api_format == ModelApiFormat.ANTHROPIC_MESSAGES:
            provider, default_base = "Anthropic", "https://api.anthropic.com"
        else:
            provider, default_base = "OpenAI", "https://api.openai.com/v1"
        env = {
            "MODEL_NAME": model,
            "MODEL_PROVIDER": provider,
            "API_BASE": connection.execution_base_url or default_base,
            "API_KEY": connection.api_key or "",
            "ENDPOINT_PROFILE": (
                "anthropic" if use_host_model and provider == "Anthropic"
                else "openai_compatible" if connection.user_supplied_base_url
                else "openai"
            ),
        }
        if not env["API_KEY"]:
            raise ValueError("JiuwenSwarm requires a model API key in Harbor's model configuration")
        config_path = f"{ADAPTER_DIR}/request.json"
        await self._upload_config_text(
            environment, content=json.dumps(instruction), remote_path=config_path, filename="request.json",
        )
        trace_file = shlex.quote(str(self.environment_logs_dir / "jiuwen-trace.otlp.json"))
        bin_dir = shlex.quote(f"{self.options.runtime_venv}/bin")
        bridge_arg = f" {shlex.quote(self.reliability_bridge)}" if self.reliability_bridge else ""
        command = (
            'export PYTHONDONTWRITEBYTECODE=1; '
            f'exec {bin_dir}/python {ADAPTER_DIR}/run.py {config_path} {trace_file}{bridge_arg}'
        )
        await self.exec_as_agent(environment, command=command, env=env, cwd=environment.task_env_config.workdir)
