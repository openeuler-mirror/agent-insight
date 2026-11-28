"""Run the xiaoO CLI inside the Harbor task environment."""
import base64
import json
import os
from pathlib import Path
import shlex

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.models.model_api_format import ModelApiFormat

from harness_cache import XIAOO_AGENT, XIAOO_VERSION


COLLECTOR_DIR = "/tmp/insight-xiaoo-collector"
COLLECTOR_FILES = ("hooker_main.py", "otel_trace.py", "otel_spans.py", "otlp_http.py", "session_ids.py")


class XiaoO(BaseInstalledAgent):
    options_model = InstalledAgentOptions
    capabilities = AgentCapabilities(base_url=True)
    MODEL_CONNECTION = ModelConnectionSpec(
        default_provider="openai",
        agent_provider_access=ProviderAccess(api_key_candidate_names=["XIAOO_API_KEY"]),
        supported_api_formats=[ModelApiFormat.OPENAI_CHAT_COMPLETIONS, ModelApiFormat.ANTHROPIC_MESSAGES],
        default_api_format_by_provider={
            "anthropic": ModelApiFormat.ANTHROPIC_MESSAGES,
            "default": ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
        },
    )

    @staticmethod
    def name():
        return XIAOO_AGENT

    def get_version_command(self):
        return "xiaoo --cli --version"

    async def install(self, environment):
        if await self._detect_version(environment) != XIAOO_VERSION:
            raise RuntimeError(f"xiaoO requires a compatible Linux binary version {XIAOO_VERSION} in the task sandbox")
        self._version = XIAOO_VERSION
        check = await self.exec_as_agent(environment, command="python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))'")
        self._collector_ready = check.return_code == 0
        if not self._collector_ready:
            return
        adjacent = Path(__file__).resolve().parent / "xiaoo-trace-collector"
        source = adjacent if adjacent.is_dir() else Path(__file__).resolve().parents[2] / "scripts/xiaoo-trace-collector"
        await self.exec_as_agent(environment, command=f"mkdir -p {COLLECTOR_DIR}")
        for name in COLLECTOR_FILES:
            await environment.upload_file(source / name, f"{COLLECTOR_DIR}/{name}")
        hooks = [
            {"id": name, "hook_point": hook, "command": f"exec python3 {COLLECTOR_DIR}/hooker_main.py {op}"}
            for name, hook, op in json.loads((source / "hooks.json").read_text(encoding="utf-8"))
        ]
        await self._upload_config_text(
            environment, content=json.dumps(hooks), remote_path=f"{COLLECTOR_DIR}/plugin.json", filename="plugin.json",
        )

    @with_prompt_template
    async def run(self, instruction, environment, context):
        use_host_model = bool(os.environ.get("INSIGHT_HARBOR_MODEL_CONFIG"))
        if use_host_model:
            provider, _, model = self.model_name.partition("/")
            base_url = os.environ.get("INSIGHT_HARBOR_MODEL_BASE_URL")
            api_key = os.environ.get("INSIGHT_HARBOR_MODEL_API_KEY")
        else:
            connection = self.model_connection
            provider = connection.provider or "openai"
            if connection.model_api_format == ModelApiFormat.ANTHROPIC_MESSAGES:
                provider = "anthropic"
            elif connection.user_supplied_base_url:
                provider = "openai-compatible"
            model = connection.model_id
            base_url = connection.execution_base_url
            api_key = connection.api_key
        cli_log = str(self.environment_logs_dir / "xiaoo.jsonl")
        config = [
            "[llm]",
            f"provider = {json.dumps(provider)}",
            f"model = {json.dumps(model)}",
        ]
        if api_key or not use_host_model:
            config.append('api_key_env = "INSIGHT_XIAOO_MODEL_KEY"')
        if base_url:
            config.append(f"api_base = {json.dumps(base_url)}")
        config += [
            "[operation_backend]", 'kind = "local"',
            "[trace]", 'storage_backend = "noop"',
        ]
        if self._collector_ready:
            config += ["[hooker]", f'plugins = ["{COLLECTOR_DIR}/plugin.json"]']
        trace_file = shlex.quote(str(self.environment_logs_dir / "xiaoo-trace.otlp.json"))
        script_config = shlex.quote("\n".join(config) + "\n")
        prompt = base64.b64encode(instruction.encode()).decode()
        command = (
            'set -eu; umask 077; cfg=$(mktemp -d); trap \'rm -rf "$cfg"\' EXIT; '
            f'export AGENT_INSIGHT_HOME="$cfg/insight" AGENT_INSIGHT_XIAOO_OTEL_BUF="$cfg/trace" AGENT_INSIGHT_XIAOO_OTLP_FILE={trace_file}; '
            f'printf %s {script_config} > "$cfg/config.toml"; '
            'printf "%s" \'{"mcpServers":{}}\' > "$cfg/mcp.json"; '
            f'printf %s {prompt} | base64 -d > "$cfg/prompt"; '
            'xiaoo --cli run --config "$cfg/config.toml" --mcp-config "$cfg/mcp.json" '
            f'--agent defaultagent --format json < "$cfg/prompt" > {shlex.quote(cli_log)}'
        )
        env = {"AGENT_INSIGHT_XIAOO_MODEL": model}
        if api_key:
            env["INSIGHT_XIAOO_MODEL_KEY"] = api_key
        result = await self.exec_as_agent(environment, command=command, env=env)
        if result.return_code != 0:
            raise NonZeroAgentExitCodeError(f"xiaoO exited with code {result.return_code}")
