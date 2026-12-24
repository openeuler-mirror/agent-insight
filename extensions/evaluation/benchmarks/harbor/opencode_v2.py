"""Run the OpenCode v2 CLI in a Harbor task sandbox."""
import json
import os
import re
import shlex
import benchmark_skill
from device_operations import probe_device, run_device
from typing import Literal

import semver

from harbor.agents.installed.base import NonZeroAgentExitCodeError, with_prompt_template
from harbor.agents.installed.opencode import OpenCode, OpenCodeOptions
from harbor.models.model_api_format import ModelApiFormat

from opencode_profile import PROFILE_MOUNT, resolve_command_prompt

# OpenCode's own log, copied out of the per-session data directory after each run.
SERVER_LOG_FILENAME = "opencode-server.log"


def configure_mounted_web_tools(config, *, disabled, version):
    if not disabled:
        config.setdefault("websearch", False)
        return

    if semver.Version.parse(version) < semver.Version(2, 0, 29):
        raise ValueError(f"Harbor 禁用联网工具需要 OpenCode v2.0.29 或更高版本，当前为 {version}")
    config["websearch"] = False
    policies = config.setdefault("policies", [])
    if not isinstance(policies, list):
        raise ValueError("OpenCode policies 必须是有序列表")
    policies.extend({"action": "tool.use", "resource": f"{tool}:*", "effect": "deny"}
                    for tool in ("websearch", "webfetch"))


class OpenCodeMountedOptions(OpenCodeOptions):
    benchmark_skill: dict | None = None
    native_agent: str
    device_session: str | None = None
    # Harbor validates the Job before the plugin selects the binary for each sandbox.
    binary_source: Literal["client-installation", "linux-release"] | None = None


class OpenCodeMounted(OpenCode):
    executable = "/usr/local/bin/opencode"
    options_model = OpenCodeMountedOptions

    @staticmethod
    def name():
        return "opencode-mounted"

    async def setup(self, environment):
        if self.options.device_session is None:
            return await super().setup(environment)
        # BaseInstalledAgent.setup creates /installed-agent as root in a container.
        if not re.fullmatch(r"ses_[a-f0-9]{26}", self.options.device_session):
            raise ValueError("Invalid device session")
        version = self.parse_version(await probe_device(environment, ["--version"]))
        if not re.fullmatch(r"2\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?", version):
            raise RuntimeError("OpenCode v2 is required on the device")
        self._version = version

    def _cli_args(self, model, agent):
        args = ["run", "--standalone", "--format", "json"]
        if self.options.device_session:
            args.extend(["--session", self.options.device_session, "--title", "Evaluation case"])
        else:
            args.append("--auto")
        if model:
            args.extend(["--model", model])
        return [*args, "--agent", agent]

    async def install(self, environment):
        if self.options.binary_source is None:
            raise RuntimeError("挂载的 OpenCode 缺少可执行文件来源")
        expected = self.options.version
        if not expected or await self._detect_version(environment) != expected:
            raise RuntimeError(f"挂载的 OpenCode 无法在题目沙箱运行或版本与 {expected} 不一致")
        self._version = expected

    def get_version_command(self):
        return f"{self.executable} --version"

    def parse_version(self, stdout):
        return stdout.strip().removeprefix("opencode ").removeprefix("v")

    def _convert_events_to_trajectory(self, events):
        """Keep every reply in the trajectory, since Harbor's OpenCode converter only keeps parts
        inside a closed step:

        - OpenCode v2 may emit the final reply outside step_start/step_finish; it gets its own turn.
        - When the process ends (for example a non-zero exit) after a step started but before it
          finished, the last step is closed so its reply is not dropped; a step that never got
          any content (a dropped connection) is left out.
        - After reporting an error, OpenCode prints the final reply once more; that copy is
          dropped when it repeats the reply already streamed.
        """
        framed, inside, filled, previous, last_text = [], False, False, None, None
        for event in events:
            kind = event.get("type")
            if kind == "text":
                text = (event.get("part") or {}).get("text")
                repeated = previous == "error" and text == last_text
                previous, last_text = kind, text
                if repeated:
                    continue
            previous = kind
            if kind in ("text", "reasoning") and not inside:
                framed += [{"type": "step_start", "timestamp": event.get("timestamp")}, event,
                           {"type": "step_finish", "part": {}}]
                continue
            if kind == "step_start":
                inside, filled = True, False
            elif kind == "step_finish":
                inside = False
            elif inside and kind in ("text", "reasoning", "tool_use"):
                filled = True
            framed.append(event)
        if inside and filled:
            framed.append({"type": "step_finish", "part": {}})
        return super()._convert_events_to_trajectory(framed)

    async def _reported_error(self, environment, output):
        """The last error OpenCode wrote to its JSON output, as "type: message", or None.

        Harbor keeps only the head and tail of a failed command's output, which usually cuts
        OpenCode's error event; the full output is still in the sandbox log.
        """
        try:
            found = await self.exec_as_agent(
                environment, command=f"grep -F '\"type\":\"error\"' {shlex.quote(str(output))} | tail -n 1 || true",
            )
            event = json.loads((found.stdout or "").strip().splitlines()[-1])
        except Exception:
            return None
        error = event.get("error") if isinstance(event, dict) else None
        if not isinstance(error, dict):
            return None
        return ": ".join(str(part) for part in (error.get("type"), error.get("message")) if part) or None

    def _sandbox_model_env(self, model, provider, model_id):
        host_config = os.environ.get("INSIGHT_HARBOR_MODEL_CONFIG")
        if host_config:
            config = json.loads(host_config)
            if config["model"] != model:
                raise ValueError("OpenCode v2 connection does not match dispatched model")
            provider_config = config["provider"]
            settings = provider_config["settings"]
            if base_url := os.environ.get("INSIGHT_HARBOR_MODEL_BASE_URL"):
                settings["baseURL"] = base_url
            if key := os.environ.get("INSIGHT_HARBOR_MODEL_API_KEY"):
                settings["apiKey"] = key
            return {"OPENCODE_CONFIG_CONTENT": json.dumps({"providers": {provider: provider_config}})}

        connection = self.model_connection
        settings = {}
        if connection.execution_base_url:
            settings["baseURL"] = connection.execution_base_url
        provider_config = {"models": {model_id: {}}, "settings": settings}
        if connection.model_api_format == ModelApiFormat.ANTHROPIC_MESSAGES:
            provider_config["package"] = "@opencode/ai/providers/anthropic-compatible"
        elif connection.user_supplied_base_url:
            provider_config["package"] = "@opencode/ai/providers/openai-compatible"
        env = dict(connection.env)
        if connection.api_key:
            provider_config["env"] = ["INSIGHT_OPENCODE_MODEL_KEY"]
            env["INSIGHT_OPENCODE_MODEL_KEY"] = connection.api_key
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps({"providers": {provider: provider_config}})
        return env

    def _cli_completion_command(self, output):
        """Optional command that reads the per-session data before sandbox cleanup."""
        return ""

    async def _run_cli(self, environment, instruction, model, env, *, agent, prefix):
        output = self.environment_logs_dir / self._OUTPUT_FILENAME
        server_log = self.environment_logs_dir / SERVER_LOG_FILENAME
        argv = [self.executable, *self._cli_args(model, agent), "--", instruction]
        # OpenCode writes its own log under the session's data directory, which is discarded with the
        # sandbox; keep a copy beside the output so a non-zero exit can be explained, then keep the exit code.
        completion_command = self._cli_completion_command(output)
        keep_log = (
            'status=$? cli_status=${PIPESTATUS[0]} output_status=${PIPESTATUS[1]}; '
            f'cp "${{XDG_DATA_HOME:-$HOME/.local/share}}/opencode/log/opencode.log" '
            f'{shlex.quote(str(server_log))} 2>/dev/null; {completion_command}exit $status'
        )
        try:
            result = await self.exec_as_agent(
                environment,
                command=(f"set -o pipefail; {prefix}{shlex.join(argv)} </dev/null 2>&1 | tee {shlex.quote(str(output))}; "
                         f"{keep_log}"),
                env=env,
                cwd=environment.task_env_config.workdir,
            )
        except NonZeroAgentExitCodeError as error:
            # Keep Harbor's classification; put OpenCode's own reason first so it survives truncation.
            reason = await self._reported_error(environment, output)
            if reason:
                raise type(error)(f"OpenCode 报告的错误：{reason}\n{error}") from error
            raise
        for line in (result.stdout or "").splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and event.get("type") == "error":
                raise NonZeroAgentExitCodeError("OpenCode v2 emitted an error: " + str(event.get("error")))
        if result.return_code:
            raise NonZeroAgentExitCodeError(f"OpenCode exited with code {result.return_code}")

    def sandbox_plugins(self):
        """Plugin directories inside the sandbox loaded after the user's own and checked like them."""
        return []

    @with_prompt_template
    async def run(self, instruction, environment, context):
        if self.options.device_session:
            self._instruction = instruction
            args = self._cli_args(self.model_name, self.options.native_agent)
            # The client owns the executable and the single native Trace collector.
            return await run_device(environment, args, instruction, self.logs_dir, skills_dir=self.skills_dir)
        local = json.loads(os.environ["INSIGHT_HARBOR_OPENCODE"])
        model = self._execution_model_name()
        if local["agent"] != self.options.native_agent or local["version"] != self._version:
            raise ValueError("挂载的 OpenCode 版本或 Agent 与派题不一致")
        provider, _, model_id = model.partition("/")
        env = self._sandbox_model_env(model, provider, model_id)
        settings = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        profile = await self.exec_as_agent(environment, command=f"cat {PROFILE_MOUNT}/settings.json")
        if profile.return_code:
            raise RuntimeError("无法在沙箱读取 OpenCode 用户配置")
        user = json.loads(profile.stdout)
        if self.skills_dir:
            user["skills"] = [*user.get("skills", []), self.skills_dir]
        if not local.get("command"):
            from opencode_profile import COMMAND_PROMPT, COMMAND_DIRECTORIES
            match = COMMAND_PROMPT.match(instruction.lstrip())
            if match:
                name = match[1]
                definition = (user.get("commands") or {}).get(name)
                if definition is not None:
                    local["command"] = {"name": name, "definition": definition}
                else:
                    for directory in COMMAND_DIRECTORIES:
                        file = shlex.quote(f"{PROFILE_MOUNT}/config-home/opencode/{directory}/{name}.md")
                        found = await self.exec_as_agent(environment, command=f"test ! -f {file} || head -c 32769 -- {file}")
                        if found.stdout:
                            if len(found.stdout.encode()) > 32768:
                                raise ValueError(f"OpenCode 命令 /{name} 超过 32 KiB")
                            local["command"] = {"name": name, "markdown": found.stdout}
                            break
        instruction, agent, definition = resolve_command_prompt(local, instruction, model)
        pinned = getattr(self.options, "benchmark_skill", None)
        if pinned:
            instruction, entry, markdown = await benchmark_skill.prepare(self, environment, instruction, "opencode")
            user["skills"] = [self.skills_dir] if entry else []
        self._instruction = instruction
        user["providers"] = settings["providers"]
        agents = user.setdefault("agents", {})
        agents[agent] = {**agents.get(agent, {}), **definition}
        configure_mounted_web_tools(user, disabled=self.options.disable_web_search, version=self._version)
        extra = self.sandbox_plugins()
        user["plugins"] = [*user["plugins"], *extra]
        env.update({
            "OPENCODE_CONFIG_CONTENT": json.dumps(user),
            "OPENCODE_DISABLE_PROJECT_CONFIG": "true",
            "OPENCODE_CONFIG_PROJECT_DISABLE": "true",
            "OPENCODE_DISABLE_CLAUDE_CODE": "true",
            "OPENCODE_DISABLE_MODELS_FETCH": "true",
            "INSIGHT_OPENCODE_AGENT": agent,
            "INSIGHT_OPENCODE_INVENTORY": str(self.environment_logs_dir / "opencode-runtime.json"),
            "INSIGHT_OPENCODE_MCP": json.dumps([
                name for name, item in user.get("mcp", {}).get("servers", {}).items() if not item.get("disabled")
            ]),
            "INSIGHT_OPENCODE_PLUGINS": json.dumps([
                target for item in user["plugins"]
                if (target := item if isinstance(item, str) else item["package"]).startswith(f"{PROFILE_MOUNT}/assets/")
            ] + extra),
        })
        for name in re.findall(r"\{env:([A-Za-z_][A-Za-z0-9_]*)\}", env["OPENCODE_CONFIG_CONTENT"]):
            if name not in env:
                if name not in os.environ:
                    raise ValueError(f"OpenCode 配置引用了未设置的环境变量 {name}")
                if name in {"PATH", "HOME", "API_HOST", "API_PORT", "API_INSTANCE_ID"} or name.startswith(("XDG_", "OPENCODE_", "INSIGHT_", "AGENT_INSIGHT_", "DEVICE_", "STORAGE_", "WORKER_", "OBSERVATION_", "EVALUATION_", "PLATFORM_")):
                    raise ValueError(f"OpenCode 配置不能引用客户端运行变量 {name}")
                env[name] = os.environ[name]
        prefix = (
            f'session_home=$(mktemp -d) && cp -R {PROFILE_MOUNT}/config-home "$session_home/config" || exit 1; '
            'export HOME="$session_home" XDG_DATA_HOME="$session_home/data" '
            'XDG_CACHE_HOME="$session_home/cache" XDG_STATE_HOME="$session_home/state" '
            'XDG_CONFIG_HOME="$session_home/config"; '
            'umask 077; printf "%s" "$OPENCODE_CONFIG_CONTENT" > "$XDG_CONFIG_HOME/opencode/opencode.json" || exit 1; '
            'unset OPENCODE_CONFIG_CONTENT; '
        )
        try:
            await self._run_cli(environment, instruction, model, env, agent=agent, prefix=prefix)
        except NonZeroAgentExitCodeError:
            await self._check_inventory(environment, env, required=False)
            raise
        await self._check_inventory(environment, env)
        if pinned:
            events = await benchmark_skill.read_file(environment, self.environment_logs_dir / self._OUTPUT_FILENAME)
            benchmark_skill.attest(self, benchmark_skill.opencode_loaded(events, entry, markdown))

    async def _check_inventory(self, environment, env, required=True):
        inventory = await self.exec_as_agent(
            environment, command=f'cat {shlex.quote(env["INSIGHT_OPENCODE_INVENTORY"])}',
        )
        if inventory.return_code:
            if required:
                raise RuntimeError("OpenCode 挂载检查失败：未收到沙箱工具清单")
            return
        report = json.loads(inventory.stdout)
        if report.get("missingAgent"):
            raise RuntimeError("OpenCode 挂载检查失败：Agent 未就绪 " + report["missingAgent"])
        if report.get("missingPlugins"):
            raise RuntimeError("OpenCode 挂载检查失败：插件未加载 " + ", ".join(report["missingPlugins"]))
        if report["missing"]:
            raise RuntimeError("OpenCode 挂载检查失败：本地 MCP 未就绪 " + ", ".join(report["missing"]))
