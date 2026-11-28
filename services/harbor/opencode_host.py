"""Run a private local OpenCode session with tools scoped to one Harbor Trial."""

import asyncio
from hmac import compare_digest
import json
import os
from pathlib import Path, PurePosixPath
import re
from secrets import token_urlsafe
import shlex
import shutil
import signal
from tempfile import NamedTemporaryFile, TemporaryDirectory
from time import monotonic
from uuid import uuid4

import yaml
from harbor.agents.installed.opencode import OpenCode, OpenCodeOptions

AGENT = "opencode-host"
TOOLS = frozenset(("read", "edit", "write", "grep", "glob", "shell", "patch"))
BRIDGE_LOST = "INSIGHT_HARBOR_BRIDGE_DISCONNECTED"
MAX_REQUEST = 1024 * 1024


def resolve_command_prompt(local, instruction, model):
    name = local["agent"]
    definition = local["definition"]
    command = local.get("command")
    if not command:
        return instruction, name, definition

    match = re.fullmatch(r"/([A-Za-z][A-Za-z0-9_:-]{0,79})(?:\s+([\s\S]*))?", instruction.strip())
    if not match or match[1] != command["name"]:
        raise ValueError("OpenCode command does not match the dispatched instruction")
    label = f"/{command['name']}"
    settings = command.get("definition")
    if "markdown" in command:
        header = re.match(r"^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", command["markdown"])
        try:
            settings = (yaml.safe_load(header[1]) or {}) if header else {}
        except yaml.YAMLError:
            raise ValueError(f"OpenCode command {label} metadata is invalid") from None
        if isinstance(settings, dict):
            settings["template"] = command["markdown"][header.end() if header else 0:].strip()
    if not isinstance(settings, dict) or not isinstance(settings.get("template"), str):
        raise ValueError(f"OpenCode command {label} needs a text template")
    template = settings["template"].strip()
    if not template or re.search(r"!`|\$[1-9]|@\{", template) or settings.get("subagent") or settings.get("subtask"):
        raise ValueError(f"OpenCode command {label} uses unsupported expansion or background execution")
    if settings.get("model") not in (None, model):
        raise ValueError(f"OpenCode command {label} selects a different model from the experiment")
    if settings.get("agent") not in (None, name):
        target = local.get("commandAgent")
        if not target or target["id"] != settings["agent"]:
            raise ValueError(f"OpenCode command {label} requires an unavailable Agent")
        name, definition = target["id"], target["definition"]
    arguments = match[2] or ""
    prompt = template.replace("$ARGUMENTS", arguments) if "$ARGUMENTS" in template else "\n\n".join(filter(None, (template, arguments)))
    return prompt, name, definition


class OpenCodeHostOptions(OpenCodeOptions):
    native_agent: str


class TrialBridge:
    def __init__(self, trial, environment, audit, expected_session=None, host_workspace=None):
        self.trial = trial
        self.environment = environment
        self.audit = audit
        self.sandbox_dir = f"/tmp/ih-tools-{uuid4().hex}"
        self.runner = self.sandbox_dir + "/opencode-tools"
        self.host_workspaces = (host_workspace, host_workspace.resolve()) if host_workspace else ()
        self.workspace = None
        self.token = token_urlsafe(32)
        self.ready = asyncio.Event()
        self.lost = asyncio.Event()
        self.session = None
        self.expected_session = expected_session
        self.clients = {}
        self.operations = asyncio.Lock()

    async def prepare(self):
        platform = await self.environment.exec("uname -sm && pwd -P", timeout_sec=10)
        architectures = {"Linux x86_64": "amd64", "Linux aarch64": "arm64", "Linux arm64": "arm64"}
        lines = platform.stdout.splitlines()
        machine = " ".join(lines[0].split()) if lines else ""
        if platform.return_code or machine not in architectures:
            raise RuntimeError(f"Unsupported Harbor OpenCode sandbox platform: {machine or 'unknown'}")
        if len(lines) != 2 or not PurePosixPath(lines[1]).is_absolute():
            raise RuntimeError("Could not identify the Harbor OpenCode working directory")
        self.workspace = PurePosixPath(lines[1])
        configured = os.environ.get("INSIGHT_OPENCODE_TOOLS_DIR")
        tools = Path(configured) if configured else Path(__file__).parent / "opencode-tools" / "bin"
        binary = tools / f"linux-{architectures[machine]}"
        if not binary.is_file():
            raise RuntimeError(f"Insight client is missing the Harbor OpenCode tool runner: {binary.name}")
        created = await self.environment.exec(f"mkdir -m 700 {shlex.quote(self.sandbox_dir)}", timeout_sec=10)
        if created.return_code:
            raise RuntimeError("Could not create the Harbor OpenCode tool directory")
        await self.environment.upload_file(binary, self.runner)
        runner = shlex.quote(self.runner)
        checked = await self.environment.exec(f"chmod 700 {runner} && {runner} --version", timeout_sec=10)
        if checked.return_code or checked.stdout.strip() != "insight-tools/1":
            raise RuntimeError("Could not start the Harbor OpenCode tool runner in the sandbox")

    def sandbox_path(self, value):
        path = PurePosixPath(value)
        for host in self.host_workspaces:
            if path.is_relative_to(host):
                return str(self.workspace / path.relative_to(host))
        return value

    async def invoke(self, tool, args):
        if self.host_workspaces:
            args = dict(args)
            key = "workdir" if tool == "shell" else "path"
            if isinstance(args.get(key), str):
                args[key] = self.sandbox_path(args[key])
            if tool == "patch":
                args["patchText"] = re.sub(
                    r"^(\*\*\* (?:Add File|Update File|Delete File|Move to): )([^\r\n]+)",
                    lambda match: match[1] + self.sandbox_path(match[2]),
                    args["patchText"], flags=re.MULTILINE,
                )
        payload = json.dumps(args, ensure_ascii=True)
        command = shlex.join([self.runner, tool])
        if len(payload) > 32_000:
            target = f"{self.sandbox_dir}/{uuid4().hex}.json"
            with NamedTemporaryFile(mode="w") as stream:
                stream.write(payload)
                stream.flush()
                await self.environment.upload_file(stream.name, target)
            command += " " + shlex.quote(target)
        else:
            command += " <<'INSIGHT_TOOL_ARGS'\n" + payload + "\nINSIGHT_TOOL_ARGS"
        timeout = 30 if tool in ("grep", "glob") else 60
        if tool == "shell" and not args.get("background"):
            timeout = (args.get("timeout") or 120_000) / 1000 + 5
        result = await self.environment.exec(command, timeout_sec=timeout)
        if result.return_code:
            return {"ok": False, "text": (result.stderr or "Harbor tool process failed")[-2000:]}
        return json.loads(result.stdout)

    def record(self, event, **fields):
        with self.audit.open("a") as stream:
            stream.write(json.dumps({"event": event, "trialId": self.trial,
                                     "sessionId": self.session, "monotonic": monotonic(), **fields}) + "\n")

    async def handle(self, reader, writer):
        self.clients[writer] = asyncio.current_task()
        try:
            await self.respond(reader, writer)
        finally:
            self.clients.pop(writer, None)
            writer.close()

    async def respond(self, reader, writer):
        lease = False
        try:
            data = json.loads(await asyncio.wait_for(reader.readline(), 2))
            if data.get("trial") != self.trial or not compare_digest(data.get("token", ""), self.token):
                raise ValueError("Invalid Trial credential")
            tool = data["tool"]
            if tool == "ready":
                if self.lost.is_set() or self.ready.is_set() or set(data["args"]["tools"]) != TOOLS:
                    raise ValueError("Invalid or duplicate Trial tool registration")
                lease = True
                self.ready.set()
                self.record("ready")
                reply = {"ok": True, "result": {}}
            elif tool == "bind":
                session = data["session"]
                if (not self.ready.is_set() or self.lost.is_set() or self.session not in (None, session)
                        or self.expected_session not in (None, session)):
                    raise ValueError("OpenCode session does not own this Trial")
                if not isinstance(session, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", session):
                    raise ValueError("Invalid OpenCode session")
                if self.session is None:
                    self.session = session
                    self.record("session-bound")
                reply = {"ok": True, "result": {}}
            else:
                if self.session is None or self.session != data["session"] or self.lost.is_set() or tool not in TOOLS:
                    raise ValueError("Trial tool is not bound to this OpenCode session")
                async with self.operations:
                    if self.lost.is_set():
                        raise ValueError("Trial tool bridge disconnected")
                    self.record("tool-start", tool=tool)
                    call = asyncio.create_task(self.invoke(tool, data["args"]))
                    disconnected = asyncio.create_task(reader.read(1))
                    try:
                        await asyncio.wait((call, disconnected), return_when=asyncio.FIRST_COMPLETED)
                        if not call.done():
                            self.record("tool-cancelled", tool=tool)
                            return
                        reply = call.result()
                        output = (reply.get("result") or {}).get("output")
                        exit_code = output.get("exit", 0) if isinstance(output, dict) else 0
                        self.record("tool-end", tool=tool, exitCode=exit_code if reply["ok"] else 1)
                    finally:
                        for task in (call, disconnected):
                            task.cancel()
                        await asyncio.gather(call, disconnected, return_exceptions=True)
        except (KeyError, TypeError, ValueError, OSError, TimeoutError):
            reply = {"ok": False, "text": "Invalid Trial request or tool operation failed"}
        try:
            writer.write((json.dumps(reply) + "\n").encode())
            await writer.drain()
            if lease:
                await reader.read(1)
        except OSError:
            pass
        finally:
            if lease:
                self.lost.set()

    def close(self):
        self.lost.set()
        for writer in tuple(self.clients):
            writer.close()

    async def shutdown(self):
        self.close()
        pending = tuple(self.clients.values())
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)


async def stop_group(process):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            break
        try:
            await asyncio.wait_for(process.wait(), 1)
            if sig == signal.SIGKILL:
                break
        except TimeoutError:
            continue


class OpenCodeHost(OpenCode):
    options_model = OpenCodeHostOptions

    @staticmethod
    def name():
        return AGENT

    def version(self):
        return json.loads(os.environ.get("INSIGHT_HARBOR_OPENCODE", "{}")).get("version", "unknown")

    async def setup(self, environment):
        pass

    async def run(self, instruction, environment, context):
        local = json.loads(os.environ["INSIGHT_HARBOR_OPENCODE"])
        config = json.loads(os.environ["INSIGHT_HARBOR_MODEL_CONFIG"])
        selected = self.options.native_agent
        if local["agent"] != selected or config["agent"] != f"{AGENT}.{selected}" or config["model"] != self.model_name:
            raise ValueError("Local OpenCode selection does not match dispatched Agent or model")
        instruction, native, definition = resolve_command_prompt(local, instruction, self.model_name)
        provider, _, _ = self.model_name.partition("/")
        connection = config["provider"]
        for key, name in (("baseURL", "BASE_URL"), ("apiKey", "API_KEY")):
            if value := os.environ.get(f"INSIGHT_HARBOR_MODEL_{name}"):
                connection["settings"][key] = value

        trace = json.loads(os.environ.get("INSIGHT_HARBOR_OPENCODE_TRACE", "null"))
        with TemporaryDirectory(prefix="ih-oc-", dir="/tmp") as folder:
            root = Path(folder)
            plugin = root / "plugin"
            plugin.mkdir()
            shutil.copyfile(Path(__file__).with_name("opencode_host_bridge.ts"), plugin / "index.ts")
            for name in ("home", "work"):
                (root / name).mkdir()

            policies = [{"action": "*", "effect": "deny", "resource": "*"}]

            settings = {
                "providers": {provider: connection},
                "agents": {native: {**definition, "permissions": policies}},
                "permissions": policies,
                "plugins": [str(plugin)],
            }
            if trace:
                collector = root / "collector"
                collector.mkdir()
                uri = Path(trace["collector"]).as_uri()
                (collector / "index.ts").write_text(f"export {{ default }} from {json.dumps(uri)};\n")
                settings["plugins"].append(str(collector))
            socket = root / "bridge"
            bridge = TrialBridge(str(self.context_id), environment, self.logs_dir / "opencode-bridge.jsonl",
                                 expected_session=trace["sessionId"] if trace else None, host_workspace=root / "work")
            await bridge.prepare()
            if command := local.get("command"):
                bridge.record("command-resolved", command=command["name"], agent=native)
            env = {key: value for key, value in os.environ.items() if key in {
                "PATH", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY",
            }}
            env.update({
                "HOME": str(root / "home"), "OPENCODE_TEST_HOME": str(root / "home"),
                **{f"XDG_{key}_HOME": str(root / key.lower()) for key in ("CONFIG", "DATA", "CACHE", "STATE")},
                "OPENCODE_CONFIG_CONTENT": json.dumps(settings),
                "OPENCODE_DISABLE_PROJECT_CONFIG": "true",
                "OPENCODE_DISABLE_CLAUDE_CODE": "true",
                "OPENCODE_CONFIG_PROJECT_DISABLE": "true",
                "OPENCODE_DISABLE_MODELS_FETCH": "true",
                "INSIGHT_TRIAL_SOCKET": str(socket), "INSIGHT_TRIAL_TOKEN": bridge.token,
                "INSIGHT_TRIAL_ID": bridge.trial, "INSIGHT_TRIAL_FAILURE": str(root / "bridge-disconnected"),
            })
            if trace:
                env.update(trace["env"])
            server = await asyncio.start_unix_server(bridge.handle, path=socket, limit=MAX_REQUEST)
            async with server:
                await self.run_session(local["executable"], native, instruction, root / "work", env, bridge)

    async def run_session(self, executable, native, instruction, cwd, env, bridge):
        # The standalone process group can be stopped without touching the user's OpenCode service.
        with (self.logs_dir / self._OUTPUT_FILENAME).open("wb") as output, (self.logs_dir / "opencode.stderr").open("wb") as errors:
            session_args = ["--session", bridge.expected_session] if bridge.expected_session else []
            process = await asyncio.create_subprocess_exec(
                executable, "run", "--standalone", "--agent", native, "--model", self.model_name,
                *session_args, "--auto", "--format", "json", "--", instruction,
                cwd=cwd, env=env, stdin=asyncio.subprocess.DEVNULL, stdout=output, stderr=errors,
                start_new_session=True,
            )
            finished = asyncio.create_task(process.wait())
            ready = asyncio.create_task(bridge.ready.wait())
            lost = asyncio.create_task(bridge.lost.wait())
            try:
                await asyncio.wait((finished, ready), timeout=15, return_when=asyncio.FIRST_COMPLETED)
                if not bridge.ready.is_set():
                    raise RuntimeError("OpenCode Trial tool plugin did not confirm readiness")
                await asyncio.wait((finished, lost), return_when=asyncio.FIRST_COMPLETED)
                if bridge.lost.is_set() and not finished.done():
                    # A normal process exit also closes the lease just before wait() completes.
                    try:
                        await asyncio.wait_for(asyncio.shield(finished), 0.15)
                    except TimeoutError:
                        raise RuntimeError(BRIDGE_LOST) from None
                if Path(env["INSIGHT_TRIAL_FAILURE"]).exists():
                    raise RuntimeError(BRIDGE_LOST)
                if process.returncode or self._error_messages():
                    raise RuntimeError(f"OpenCode standalone session failed (exit {process.returncode})")
            finally:
                await stop_group(process)
                bridge.record("stopped", exitCode=process.returncode)
                await bridge.shutdown()
                for task in (finished, ready, lost):
                    task.cancel()
                await asyncio.gather(finished, ready, lost, return_exceptions=True)
