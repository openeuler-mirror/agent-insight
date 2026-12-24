"""Run the xiaoO CLI inside the Harbor task environment."""
import json
import benchmark_skill
from device_operations import probe_device, run_device
import os
import re
import subprocess
import tomllib
import tempfile
from datetime import date, time
from pathlib import Path
import shlex

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.models.model_api_format import ModelApiFormat

from harness_cache import XIAOO_AGENT, XIAOO_VERSION
from opencode_profile import IGNORED_ASSETS, copy_asset
from reliability import XIAOO_PLUGIN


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


def command_parts(instruction):
    parts = instruction.strip().split(None, 1)
    if not parts or not parts[0].startswith("/"):
        return "", ""
    return parts[0][1:], parts[1] if len(parts) > 1 else ""


def stage_command(instruction, directory):
    name, _ = command_parts(instruction)
    commands = Path.home() / ".xiaoo/commands"
    if not name or "/" in name or not commands.is_dir():
        return None
    for entry in commands.iterdir():
        if entry.suffix != ".md" or entry.stem.lower() != name.lower():
            continue
        try:
            target = entry.resolve(strict=True)
            if not target.is_file():
                raise ValueError(f"xiaoO 命令 /{name} 的模板须为普通文件")
            body = target.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError, RuntimeError) as exc:
            raise ValueError(f"无法读取 xiaoO 命令 /{name}") from exc
        if body.startswith("---"):
            _, separator, remainder = body[3:].partition("\n---")
            if separator:
                body = remainder.strip()
        (directory / "command-body.txt").write_text(body, encoding="utf-8")
        return entry.stem
    return None


def hook_package(manifest):
    home = Path.home() / ".xiaoo"
    if manifest.is_relative_to(home):
        parts = manifest.relative_to(home).parts
        depth = 2 if parts[0] in {"plugins", "hookers"} else 1
        if len(parts) > depth:
            root = home.joinpath(*parts[:depth])
            return root, root.relative_to(home)
    return manifest.parent, None


def package_mounts(root, target):
    names = os.listdir(root)
    private = IGNORED_ASSETS(str(root), names)
    if not private:
        return [(str(root), target)]
    mounts = []
    for name in sorted(set(names) - private):
        child = (root / name).resolve()
        if child != root and child.is_relative_to(root) and not set(child.relative_to(root).parts).intersection(private):
            if child.is_file() or child.is_dir():
                mounts.append((str(child), f"{target}/{name}"))
    return mounts


def rebase_hook_command(command, parent, packages, stage_argument):
    # Replace literal path arguments only; keep quoting, pipelines and variable expansion in the original shell.
    words = r"""(?<![^\s|;&])(?:'[^']*'|"[^"]*"|[^\s"'|;&]+)(?=$|[\s|;&])"""

    def replace(match):
        literal = match.group()
        token = literal[1:-1] if literal.startswith(("'", '"')) else literal
        if not token or any(char in token for char in "$`\\*?<>") or token.startswith("-"):
            return literal
        if token.startswith("~") and not token.startswith("~/"):
            return literal
        candidate = parent / Path(token).expanduser()
        try:
            is_file = candidate.is_file()
        except OSError:
            return literal
        if not is_file or candidate.is_relative_to("/usr/bin") or candidate.is_relative_to("/bin"):
            return literal
        resolved = candidate.resolve()
        for source, target in packages.items():
            if resolved.is_relative_to(source):
                return shlex.quote(str(Path(target) / resolved.relative_to(source)))
        target = stage_argument(str(candidate), parent)
        return shlex.quote(target) if target != str(candidate) else literal

    return re.sub(words, replace, command)


def stage_xiaoo_profile(local, directory, config_path, instruction="", model_config=None, *, reliability=False, isolate_skills=False):
    """Stage a sandbox profile while retaining the user's active extensions."""
    result = subprocess.run([local["executable"], "--cli", "--version"],
                            check=True, capture_output=True, text=True, timeout=5)
    local["version"] = result.stdout.strip()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?", local["version"]):
        raise ValueError("无法识别客户端 xiaoO 版本")
    if local["agent"] != "defaultagent":
        raise ValueError("xiaoO Agent 与本次派题不一致，请刷新后重试")
    with config_path.open("rb") as stream:
        config = tomllib.load(stream)
    if isolate_skills:
        config.pop("skills", None)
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
    adjacent = Path(__file__).resolve().parent / "xiaoo-trace-collector"
    collector = adjacent if adjacent.is_dir() else Path(__file__).resolve().parents[2] / "scripts/xiaoo-trace-collector"
    collector_ids = {name for name, _, _ in json.loads((collector / "hooks.json").read_text())}
    # The device installer registers the same events for direct OTLP upload.
    replaced_hooks = collector_ids | {"agent_" + name for name in collector_ids}

    staged_plugins, user_hook_ids = [], []
    packages, home_links, runtimes = {}, {}, {}
    mounts = []
    for plugin in hooker.get("plugins", []):
        manifest = Path(os.path.abspath(config_path.parent / Path(plugin).expanduser()))
        plugin_path = manifest.resolve(strict=True)
        entries = json.loads(plugin_path.read_text())
        user_hooks = [entry for entry in entries if entry["id"] not in replaced_hooks]
        if not user_hooks:
            continue
        root, alias = hook_package(manifest)
        root = root.resolve(strict=True)
        shared = (
            config_path.resolve().is_relative_to(root) or Path.home().resolve().is_relative_to(root)
            or root in {(Path.home() / ".xiaoo").resolve(), Path("/tmp").resolve(), Path("/var/tmp").resolve()}
            or root.parent == Path("/")
        )
        for entry in user_hooks:
            hook_id = entry["id"]
            if hook_id in hooker.get("disabled", []) or (
                str(hooker.get("default", "All")).lower() != "all" and hook_id not in hooker.get("enabled", [])
            ):
                continue
            if not shared and root not in packages:
                target = f"/opt/insight-xiaoo/extensions/{len(packages)}"
                packages[root] = target
                mounts.extend(package_mounts(root, target))
            if alias and not shared:
                home_links[str(alias)] = packages[root]
            command = entry["command"]
            tokens = shlex.split(command)
            program = next((word for word in tokens if word not in ("exec", "env") and "=" not in word), "")
            if program in ("node", "python", "python3", "bash", "sh"):
                runtimes.setdefault(program, []).append(hook_id)
            entry["command"] = rebase_hook_command(command, plugin_path.parent, packages, stage_argument)
            user_hook_ids.append(hook_id)
        name = f"hooks-{len(staged_plugins)}.json"
        (directory / name).write_text(json.dumps(user_hooks, ensure_ascii=False))
        staged_plugins.append(f"{PROFILE_MOUNT}/{name}")
    hooker["plugins"] = staged_plugins
    hooker["disabled"] = [item for item in hooker.get("disabled", []) if item not in replaced_hooks]
    hooker["enabled"] = [item for item in hooker.get("enabled", []) if item not in replaced_hooks]
    if reliability:
        manifest = Path(__file__).resolve().parent / "reliability/xiaoo/plugin.json"
        bridge_ids = {hook["id"] for hook in json.loads(manifest.read_text())}
        staged_plugins.append(XIAOO_PLUGIN)
        hooker["disabled"] = [item for item in hooker["disabled"] if item not in bridge_ids]
        # An opt-in host configuration must still activate the experiment-owned bridge.
        if str(hooker.get("default", "All")).lower() != "all":
            hooker["enabled"] = sorted(set(hooker["enabled"]) | bridge_ids)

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
    if "memory_automation" in config:
        config["memory_automation"].pop("queue_path", None)
    if model_config is not None:
        config["llm"] = model_config.copy()
    llm = config["llm"]
    llm.pop("api_key", None)
    store = config_path.parent / "llm_secrets.json"
    if store.is_file():
        # Docker needs mount points inside the read-only profile directory for the encrypted store and its key.
        for candidate in (store, config_path.parent / ".llm_secrets.json.key"):
            if candidate.is_file():
                (directory / candidate.name).touch(mode=0o600)
                mounts.append((str(candidate.resolve(strict=True)), f"{PROFILE_MOUNT}/{candidate.name}"))
    elif llm.get("api_key_env"):
        llm["api_key_env"] = "INSIGHT_XIAOO_MODEL_KEY"

    agents = config.get("agents", {})
    agent_list = agents.pop("list", [])

    def save_config(name):
        lines = [f"{toml_value(key)} = {toml_value(value)}" for key, value in config.items() if key != "agents"]
        if agents or agent_list:
            lines.append("[agents]")
            lines.extend(f"{toml_value(key)} = {toml_value(value)}" for key, value in agents.items())
            for item in agent_list:
                lines.append("[[agents.list]]")
                for key, value in item.items():
                    if key == "workspace":
                        lines.append('workspace = "."')
                    else:
                        lines.append(f"{toml_value(key)} = {toml_value(value)}")
        (directory / name).write_text("\n".join(lines) + "\n")

    save_config("config.toml")
    hooker["plugins"] = [*staged_plugins, f"{COLLECTOR_DIR}/plugin.json"]
    if str(hooker.get("default", "All")).lower() != "all":
        hooker["enabled"] = sorted(set(hooker["enabled"]) | collector_ids)
    save_config("config-trace.toml")
    local["hook_mounts"] = mounts
    local["hook_runtimes"] = list(runtimes)
    (directory / "inventory.json").write_text(json.dumps({
        "command": stage_command(instruction, directory), "homeLinks": home_links, "hookRuntimes": runtimes,
        "hooks": list(dict.fromkeys(user_hook_ids)),
        "mcp": sorted(set(mcp.get("mcpServers", {})) | {server["name"] for server in toml_servers}),
    }))


class XiaoOOptions(InstalledAgentOptions):
    benchmark_skill: dict | None = None
    device_agent: str | None = None
    native_agent: str | None = None
    binary_source: str | None = None
    binary_sha256: str | None = None


class XiaoO(BaseInstalledAgent):
    options_model = XiaoOOptions
    capabilities = AgentCapabilities(base_url=True, skills=True)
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

    async def setup(self, environment):
        if not self.options.device_agent:
            if self.skills_dir and not getattr(self.options, "benchmark_skill", None):
                raise ValueError("Unbound xiaoO Skill directory")
            return await super().setup(environment)
        self._version = await probe_device(environment, ["--cli", "--version"])
        # The paired launcher sets XIAOO_CONFIG only for Skill trials (including controls).
        if config_path := os.environ.get("XIAOO_CONFIG"):
            with open(config_path, "rb") as stream:
                profile = tomllib.load(stream)
            profile.setdefault("skills", {}).update(dirs=[], disabled=[])
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") as cfg:
                for key, value in profile.items():
                    print(toml_value(key), "=", toml_value(value), file=cfg)
                cfg.flush()
                await environment.upload_file(cfg.name, "/tmp/xiaoo.toml")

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
        if getattr(getattr(self, "options", None), "device_agent", None):
            args = ["--cli", "run", "--format", "json", "--agent", "defaultagent"]
            if self.model_name:
                provider, model = self.model_name.split("/", 1)
                args.extend(["--provider", provider, "--model", model])
            return await run_device(environment, args, instruction, self.logs_dir, skills_dir=self.skills_dir)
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
        artifacts = shlex.quote(str(self.environment_logs_dir.parent / "artifacts"))
        agent = self.options.native_agent
        if agent != "defaultagent":
            raise ValueError("xiaoO Agent 与客户端派题不一致")
        receipt = await self.exec_as_agent(environment, command=f"cat {profile}/inventory.json")
        if receipt.return_code:
            raise RuntimeError("无法读取挂载的 xiaoO 配置清单")
        inventory = dict(json.loads(receipt.stdout), version=self._version, agent=agent,
                         binarySource=self.options.binary_source, binarySha256=self.options.binary_sha256)
        selected = inventory.get("command")
        if selected:
            name, arguments = command_parts(instruction)
            if name.lower() != selected.lower():
                raise ValueError("xiaoO 命令与已准备的题目不一致")
            body = await self.exec_as_agent(environment, command=f"cat {profile}/command-body.txt")
            if body.return_code:
                raise RuntimeError(f"无法读取已挂载的 xiaoO 命令 /{selected}")
            instruction = "\n\n".join(filter(None, (body.stdout.strip(), arguments)))
        pinned = getattr(self.options, "benchmark_skill", None)
        if pinned:
            if not self._collector_ready:
                raise RuntimeError("The xiaoO Skill collector is required")
            instruction, entry, markdown = await benchmark_skill.prepare(self, environment, instruction, "xiaoo")
        prompt_arg = shlex.quote(f"--prompt={instruction}")
        command = (
            "set -eu; umask 077; cfg=$(mktemp -d); trap 'rm -rf \"$cfg\"' EXIT; "
            'export HOME="$cfg/home" XDG_CACHE_HOME="$cfg/cache" '
            'XDG_DATA_HOME="$cfg/data" XDG_STATE_HOME="$cfg/state"; mkdir -p "$HOME"; '
            f'export AGENT_INSIGHT_HOME="$cfg/insight" AGENT_INSIGHT_XIAOO_OTEL_BUF="$cfg/trace" '
            f'AGENT_INSIGHT_XIAOO_OTLP_FILE={logs}/xiaoo-trace.otlp.json; '
        )
        config_name = "config-trace.toml" if self._collector_ready else "config.toml"
        command += (
            'export XDG_CONFIG_HOME="$HOME/.config"; mkdir -p "$XDG_CONFIG_HOME/xiaoo" "$HOME/.xiaoo"; '
            # xiaoO 0.3 may save resolved model credentials beside its config.
            f'cp {profile}/{config_name} "$XDG_CONFIG_HOME/xiaoo/config.toml"; '
            f'for secret_file in llm_secrets.json .llm_secrets.json.key; do '
            f'if [ -f {profile}/"$secret_file" ]; then cp {profile}/"$secret_file" "$XDG_CONFIG_HOME/xiaoo/$secret_file"; fi; done; '
        )
        if pinned:
            section = "[skills]\ndirs = " + toml_value([self.skills_dir] if entry else []) + "\n"
            command += f'printf %s {shlex.quote(section)} >> "$XDG_CONFIG_HOME/xiaoo/config.toml"; '
        for alias, target in inventory.get("homeLinks", {}).items():
            parent = shlex.quote(str(Path(alias).parent))
            command += f'mkdir -p "$HOME/.xiaoo"/{parent}; ln -s {shlex.quote(target)} "$HOME/.xiaoo"/{shlex.quote(alias)}; '
        for program, hooks in inventory.get("hookRuntimes", {}).items():
            error = shlex.quote(f"xiaoO Hook {', '.join(hooks)} 需要可运行的 {program}")
            probe = f"{program} --version" if program not in ("bash", "sh") else f"{program} -c true"
            if program == "node":
                probe = 'node --version >/dev/null 2>&1 || { export PATH="/opt/insight-xiaoo/bin:$PATH"; node --version; }'
            command += f'{{ {probe}; }} >/dev/null 2>&1 || {{ echo {error} >&2; exit 127; }}; '
        command += (
            f'printf %s {shlex.quote(json.dumps(inventory))} > {logs}/xiaoo-runtime.json; '
            f'{EXECUTABLE} --cli run --config "$XDG_CONFIG_HOME/xiaoo/config.toml" --mcp-config {profile}/mcp.json '
            f'--agent {shlex.quote(agent)} --format json {prompt_arg} </dev/null > {logs}/xiaoo.jsonl 2> {logs}/xiaoo-stderr.log; '
            f'mkdir -p {artifacts}; '
            f'if [ ! -e {artifacts}/xiaoo-response.json ]; then '
            f'(set -C; tail -n 1 {logs}/xiaoo.jsonl > {artifacts}/xiaoo-response.json); fi'
        )
        env = {"AGENT_INSIGHT_XIAOO_MODEL": self.model_name.partition("/")[2]}
        if api_key := os.environ.get("INSIGHT_HARBOR_MODEL_API_KEY"):
            env["INSIGHT_XIAOO_MODEL_KEY"] = api_key
        result = await self.exec_as_agent(environment, command=command, env=env,
                                          cwd=environment.task_env_config.workdir)
        if result.return_code:
            detail = (getattr(result, "stderr", "") or result.stdout or "").splitlines()
            reason = next((line for line in detail if line.startswith("xiaoO Hook ")), f"xiaoO exited with code {result.return_code}")
            raise NonZeroAgentExitCodeError(reason)
        if pinned:
            trace = await benchmark_skill.read_file(environment, self.environment_logs_dir / "xiaoo-trace.otlp.json")
            benchmark_skill.attest(self, benchmark_skill.xiaoo_loaded(trace, entry, markdown))
