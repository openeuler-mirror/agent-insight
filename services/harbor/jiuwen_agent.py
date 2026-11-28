"""Run JiuwenSwarm and its native tools in the Harbor task sandbox."""
import json
import os
from pathlib import Path
import shlex

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.models.model_api_format import ModelApiFormat

from harness_cache import JIUWEN_AGENT, JIUWEN_RUNTIME, JIUWEN_VERSION

ADAPTER_DIR = "/installed-agent/jiuwenswarm"
VENV = f"{ADAPTER_DIR}/venv"
CACHED_VENV = f"{JIUWEN_RUNTIME}/venv"
VERSION_CHECK = "from importlib.metadata import version; print(version('workswarm'))"
EXTENSION_FILES = ("extension.py", "extension.yaml")


class JiuwenOptions(InstalledAgentOptions):
    cached_runtime: bool = False


class JiuwenSwarm(BaseInstalledAgent):
    options_model = JiuwenOptions
    capabilities = AgentCapabilities(base_url=True)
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
        if self.options.cached_runtime:
            check = "import faiss, numpy; " + VERSION_CHECK
            return (f"test -x {CACHED_VENV}/bin/jiuwenswarm-process && "
                    f"PYTHONDONTWRITEBYTECODE=1 {CACHED_VENV}/bin/python -c {shlex.quote(check)}")
        return (f'if [ -x {VENV}/bin/python ]; then export PATH="{VENV}/bin:$PATH"; fi; '
                f'python3 -c {shlex.quote(VERSION_CHECK)}')

    async def install(self, environment):
        if await self._detect_version(environment) == JIUWEN_VERSION:
            return
        if self.options.cached_runtime:
            raise RuntimeError(f"无法在此任务沙箱加载已挂载的 openJiuwen {JIUWEN_VERSION} 运行时，请检查 Linux 架构和 glibc 兼容性")
        installed = await self.exec_as_root(
            environment,
            command=(f"python3 -c 'import sys; sys.exit(not (3, 11) <= sys.version_info[:2] < (3, 15))' && "
                     f"python3 -m venv {VENV} && {VENV}/bin/python -m pip install "
                     f"--disable-pip-version-check workswarm=={JIUWEN_VERSION}"),
        )
        if installed.return_code != 0:
            raise RuntimeError(f"JiuwenSwarm {JIUWEN_VERSION} requires Python 3.11–3.14 with venv and access to the package index, or a preinstalled sandbox runtime")

    async def configure(self, environment):
        if await self._detect_version(environment) != JIUWEN_VERSION:
            raise RuntimeError(f"JiuwenSwarm {JIUWEN_VERSION} is unavailable in the task sandbox")
        if self.skills_dir or self.mcp_servers:
            raise ValueError("This JiuwenSwarm adapter does not provision task-supplied skills or MCP servers")
        adjacent = Path(__file__).resolve().parent / "jiuwen_extension"
        source = adjacent if adjacent.is_dir() else Path(__file__).resolve().parents[2] / "scripts/jiuwen_extension"
        extension = f"{ADAPTER_DIR}/extensions/agent-insight-observability"
        prepared = await self.exec_as_root(environment, command=f"mkdir -p {extension}")
        if prepared.return_code != 0:
            raise RuntimeError("Could not create the JiuwenSwarm extension directory")
        for name in EXTENSION_FILES:
            await environment.upload_file(source / name, f"{extension}/{name}")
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
        if self.options.cached_runtime:
            python = f'export PATH="{CACHED_VENV}/bin:$PATH"; exec {CACHED_VENV}/bin/python'
        else:
            python = f'if [ -x {VENV}/bin/python ]; then export PATH="{VENV}/bin:$PATH"; fi; exec python3'
        command = (
            'export PYTHONDONTWRITEBYTECODE=1; '
            f'{python} {ADAPTER_DIR}/run.py {config_path} {trace_file}'
        )
        await self.exec_as_agent(environment, command=command, env=env, cwd=environment.task_env_config.workdir)
