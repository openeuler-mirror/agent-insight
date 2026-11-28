"""Run the xiaoO CLI inside the Harbor task environment."""
import json
import os
import re
import subprocess
import tomllib
from datetime import date, time
from pathlib import Path
import shlex

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.models.model_api_format import ModelApiFormat

from harness_cache import XIAOO_AGENT, XIAOO_VERSION
from opencode_profile import copy_asset


COLLECTOR_DIR = "/tmp/insight-xiaoo-collector"
COLLECTOR_FILES = ("hooker_main.py", "otel_trace.py", "otel_spans.py", "otlp_http.py", "session_ids.py")


PROFILE_MOUNT = "/opt/insight-xiaoo/profile"
EXECUTABLE = "/usr/local/bin/xiaoo"


def toml_value(value):
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{toml_value(key)} = {toml_value(item)}" for key, item in value.items()) + " }"
    if isinstance(value, list):
        return "[" + ", ".join(map(toml_value, value)) + "]"
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, float):
        return repr(value)
    return json.dumps(value, ensure_ascii=False)


def stage_xiaoo_profile(local, directory, config_path):
    result = subprocess.run([local["executable"], "--cli", "--version"],
                            check=True, capture_output=True, text=True, timeout=5)
    local["version"] = result.stdout.strip()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?", local["version"]):
        raise ValueError("无法识别客户端 xiaoO 版本")
    if local["agent"] != "defaultagent":
        raise ValueError("xiaoO Agent 与本次派题不一致，请刷新后重试")
    with config_path.open("rb") as stream:
        config = tomllib.load(stream)
    directory.mkdir(mode=0o700)
    assets = {}

    def stage(path):
        source = path.resolve(strict=True)
        if source in (Path("/"), Path.home().resolve(), config_path.parent):
            raise ValueError("xiaoO 扩展路径须指向具体文件或资源目录")
        if source not in assets:
            relative = f"assets/{len(assets)}/{source.name}"
            copy_asset(source, directory / relative)
            assets[source] = f"{PROFILE_MOUNT}/{relative}"
        return assets[source]

    def stage_argument(argument, parent):
        if not argument.startswith(("/", "~/", "./", "../")):
            return argument
        path = Path(argument).expanduser()
        resolved = (parent / path).resolve()
        if resolved.is_relative_to("/usr/bin") or resolved.is_relative_to("/bin"):
            return argument
        if resolved.exists():
            return stage(resolved)
        return argument

    def stage_server(server, parent):
        if isinstance(server.get("command"), str):
            server["command"] = stage_argument(server["command"], parent)
        if isinstance(server.get("args"), list):
            server["args"] = [stage_argument(arg, parent) for arg in server["args"]]

    hooker = config.setdefault("hooker", {})
    collector_ids = set()
    adjacent = Path(__file__).resolve().parent / "xiaoo-trace-collector"
    collector = adjacent if adjacent.is_dir() else Path(__file__).resolve().parents[2] / "scripts/xiaoo-trace-collector"
    for name, _, _ in json.loads((collector / "hooks.json").read_text()):
        collector_ids.add(name)

    staged_plugins, user_hook_ids = [], []
    for plugin in hooker.get("plugins", []):
        plugin_path = (config_path.parent / Path(plugin).expanduser()).resolve(strict=True)
        entries = json.loads(plugin_path.read_text())
        user_hooks = [entry for entry in entries if entry.get("id") not in collector_ids]
        if not user_hooks:
            continue
        for entry in user_hooks:
            command = entry.get("command", "")
            for token in shlex.split(command):
                target = stage_argument(token, plugin_path.parent)
                if target != token:
                    command = command.replace(token, target)
            entry["command"] = command
            user_hook_ids.append(entry["id"])
        name = f"hooks-{len(staged_plugins)}.json"
        (directory / name).write_text(json.dumps(user_hooks, ensure_ascii=False))
        staged_plugins.append(f"{PROFILE_MOUNT}/{name}")
    hooker["plugins"] = staged_plugins
    hooker["disabled"] = [item for item in hooker.get("disabled", []) if item not in collector_ids]
    # Preserve the user's opt-in policy while enabling the collectors for this run.
    if hooker.get("default") not in (None, "All"):
        hooker["enabled"] = sorted(set(hooker.get("enabled", [])) | collector_ids)

    mcp_path = os.environ.get("XIAOO_MCP_CONFIG")
    candidates = [
        Path.cwd() / ".mcp.json", config_path.parent / "mcp.json",
        Path.home() / ".config/xiaoo/mcp.json",
    ]
    source = Path(mcp_path).expanduser().resolve(strict=True) if mcp_path else next(
        (item for item in candidates if item.is_file()), None
    )
    mcp = json.loads(source.read_text()) if source else {"mcpServers": {}}
    if source:
        for server in mcp.get("mcpServers", {}).values():
            stage_server(server, source.parent)
    toml_servers = config.get("mcp", {}).get("servers", [])
    for server in toml_servers:
        stage_server(server, config_path.parent)
    (directory / "mcp.json").write_text(json.dumps(mcp, ensure_ascii=False))

    config["operation_backend"] = {"kind": "local"}
    config.pop("server", None)
    config["trace"] = {"storage_backend": "noop"}
    config["vault"] = {"enabled": False}
    if "memory_automation" in config:
        config["memory_automation"].pop("queue_path", None)
    llm = config["llm"]
    llm.pop("api_key", None)
    if "api_key_env" in llm:
        llm["api_key_env"] = "INSIGHT_XIAOO_MODEL_KEY"

    def save_config(name):
        (directory / name).write_text("".join(f"{toml_value(key)} = {toml_value(value)}\n" for key, value in config.items()))

    save_config("config.toml")
    hooker["plugins"] = [*staged_plugins, f"{COLLECTOR_DIR}/plugin.json"]
    save_config("config-trace.toml")
    (directory / "inventory.json").write_text(json.dumps({
        "hooks": list(dict.fromkeys(user_hook_ids)),
        "mcp": sorted(set(mcp.get("mcpServers", {})) | {server["name"] for server in toml_servers}),
    }))


class XiaoOOptions(InstalledAgentOptions):
    native_agent: str | None = None
    binary_source: str | None = None
    binary_sha256: str | None = None


class XiaoO(BaseInstalledAgent):
    options_model = XiaoOOptions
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
        return f"{EXECUTABLE if self.options.binary_source else 'xiaoo'} --cli --version"

    async def install(self, environment):
        expected = self.options.version if self.options.binary_source else XIAOO_VERSION
        if not expected or await self._detect_version(environment) != expected:
            raise RuntimeError(f"挂载的 xiaoO 无法在任务沙箱运行或版本与 {expected} 不一致")
        self._version = expected
        if self.options.binary_source:
            digest = await self.exec_as_agent(environment, command=f"sha256sum {EXECUTABLE}")
            if digest.return_code or (digest.stdout or "").split()[:1] != [self.options.binary_sha256]:
                raise RuntimeError("沙箱内的 xiaoO 二进制与挂载记录不一致")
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
        if self.options.binary_source:
            return await self._run_mounted(instruction, environment)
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
        prompt_arg = shlex.quote(f"--prompt={instruction}")
        command = (
            'set -eu; umask 077; cfg=$(mktemp -d); trap \'rm -rf "$cfg"\' EXIT; '
            f'export AGENT_INSIGHT_HOME="$cfg/insight" AGENT_INSIGHT_XIAOO_OTEL_BUF="$cfg/trace" AGENT_INSIGHT_XIAOO_OTLP_FILE={trace_file}; '
            f'printf %s {script_config} > "$cfg/config.toml"; '
            'printf "%s" \'{"mcpServers":{}}\' > "$cfg/mcp.json"; '
            'xiaoo --cli run --config "$cfg/config.toml" --mcp-config "$cfg/mcp.json" '
            f'--agent defaultagent --format json {prompt_arg} </dev/null > {shlex.quote(cli_log)}'
        )
        env = {"AGENT_INSIGHT_XIAOO_MODEL": model}
        if api_key:
            env["INSIGHT_XIAOO_MODEL_KEY"] = api_key
        result = await self.exec_as_agent(environment, command=command, env=env)
        if result.return_code != 0:
            raise NonZeroAgentExitCodeError(f"xiaoO exited with code {result.return_code}")

    async def _run_mounted(self, instruction, environment):
        profile = shlex.quote(PROFILE_MOUNT)
        logs = shlex.quote(str(self.environment_logs_dir))
        agent = self.options.native_agent
        if agent != "defaultagent":
            raise ValueError("xiaoO Agent 与客户端派题不一致")
        prompt_arg = shlex.quote(f"--prompt={instruction}")
        receipt = await self.exec_as_agent(environment, command=f"cat {profile}/inventory.json")
        if receipt.return_code:
            raise RuntimeError("无法读取挂载的 xiaoO 配置清单")
        inventory = dict(json.loads(receipt.stdout), version=self._version, agent=agent,
                         binarySource=self.options.binary_source, binarySha256=self.options.binary_sha256)
        command = (
            "set -eu; umask 077; cfg=$(mktemp -d); trap 'rm -rf \"$cfg\"' EXIT; "
            'export HOME="$cfg/home" XDG_CONFIG_HOME="$cfg/config" XDG_CACHE_HOME="$cfg/cache" '
            'XDG_DATA_HOME="$cfg/data" XDG_STATE_HOME="$cfg/state"; mkdir -p "$HOME"; '
            f'export AGENT_INSIGHT_HOME="$cfg/insight" AGENT_INSIGHT_XIAOO_OTEL_BUF="$cfg/trace" '
            f'AGENT_INSIGHT_XIAOO_OTLP_FILE={logs}/xiaoo-trace.otlp.json; '
        )
        config_name = "config-trace.toml" if self._collector_ready else "config.toml"
        command += (
            f'{EXECUTABLE} --cli run --config {profile}/{config_name} --mcp-config {profile}/mcp.json '
            f'--agent {shlex.quote(agent)} --format json {prompt_arg} </dev/null > {logs}/xiaoo.jsonl; '
            f'printf %s {shlex.quote(json.dumps(inventory))} > {logs}/xiaoo-runtime.json'
        )
        env = {"AGENT_INSIGHT_XIAOO_MODEL": self.model_name.partition("/")[2]}
        if api_key := os.environ.get("INSIGHT_HARBOR_MODEL_API_KEY"):
            env["INSIGHT_XIAOO_MODEL_KEY"] = api_key
        result = await self.exec_as_agent(environment, command=command, env=env,
                                          cwd=environment.task_env_config.workdir)
        if result.return_code:
            raise NonZeroAgentExitCodeError(f"xiaoO exited with code {result.return_code}")
