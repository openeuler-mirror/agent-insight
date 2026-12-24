"""Run an authorized JiuwenSwarm enterprise Agent against a Harbor sandbox."""

import asyncio
from http.client import HTTPException
import json
import benchmark_skill
from device_operations import probe_device, run_device
import os
from pathlib import Path
from secrets import token_hex
import shlex
import sqlite3
from time import monotonic
from uuid import UUID
from urllib.error import HTTPError

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.options import AgentOptions
from pydantic import Field

from enterprise_rail.bridge import FAILURE, RELAY_VERSION, RELIABILITY_VERSION, TOOLS, post, workspace_directory
from enterprise_rail.client_config import configuration, trace_registration
from reliability import DEFAULT_FEEDBACK_LIMIT
from reliability.hook.runtime import HookRuntime

AGENT = "jiuwenswarm-enterprise"
RAW_LIMIT = 64 * 1024
EDIT = """
import sys
from pathlib import Path

path, previous, replacement, replace_all = sys.argv[1:]
file = Path(path)
if not previous:
    with file.open("x", encoding="utf-8", newline="") as f:
        f.write(replacement)
    print("created")
else:
    with file.open("r+", encoding="utf-8", newline="") as f:
        content = f.read(2 * 1024 * 1024 + 1)
        if len(content) > 2 * 1024 * 1024:
            sys.exit("File is too large to edit")
        count = content.count(previous)
        if not count or (count != 1 and replace_all != "1"):
            sys.exit("The old string must match the file unambiguously")
        f.seek(0)
        f.write(content.replace(previous, replacement))
        f.truncate()
    print(count)
"""



class Journal:
    def __init__(self, path):
        path.touch(mode=0o600, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.execute("CREATE TABLE IF NOT EXISTS operations (call TEXT PRIMARY KEY, request TEXT, result TEXT)")

    async def run(self, request, execute):
        key = request["call"]
        signature = json.dumps(request, sort_keys=True)
        prior = self.db.execute("SELECT request, result FROM operations WHERE call = ?", (key,)).fetchone()
        if prior:
            if prior[0] != signature:
                raise ValueError("Conflicting tool call replay")
            return json.loads(prior[1]) if prior[1] is not None else {"success": False, "error": FAILURE}
        with self.db:
            self.db.execute("INSERT INTO operations VALUES (?, ?, NULL)", (key, signature))
        result = await execute(request)
        with self.db:
            self.db.execute("UPDATE operations SET result = ? WHERE call = ?", (json.dumps(result), key))
        return result


def error(message):
    return {"success": False, "error": message}


async def sandbox_tool(environment, request):
    args = request["args"]
    tool = request["tool"]
    if tool == "bash":
        command = args.get("command")
        if not isinstance(command, str) or not command or args.get("run_in_background"):
            return error("Harbor requires a foreground command")
        try:
            timeout = min(max(int(args.get("timeout") or 30), 1), 45)
        except (TypeError, ValueError):
            return error("Invalid command timeout")
        cwd = args.get("workdir") or None
        if cwd is not None and not isinstance(cwd, str):
            return error("Invalid command working directory")
        try:
            result = await environment.exec(command, cwd=cwd, timeout_sec=timeout)
        except (asyncio.TimeoutError, RuntimeError) as exc:
            if isinstance(exc, RuntimeError) and str(exc) != f"Command timed out after {timeout} seconds":
                raise
            return error(f"The command timed out after {timeout} seconds. Try a narrower command.")
        content = ((result.stdout or "") + (result.stderr or ""))[:RAW_LIMIT]
        return {"success": result.return_code == 0, "data": {"content": content, "exit_code": result.return_code},
                "error": content or f"Command exited with code {result.return_code}" if result.return_code else None}
    if tool in ("grep", "glob"):
        script = Path(__file__).with_name("enterprise_rail") / "sandbox_search.py"
        command = shlex.join(["python3", "-c", script.read_text(), tool, json.dumps(args)])
        result = await environment.exec(command, timeout_sec=30)
        if result.return_code:
            return error((result.stderr or "Sandbox search failed")[:500])
        return json.loads(result.stdout)
    if tool not in TOOLS:
        return error("Unknown Harbor file tool")
    path = args.get("file_path") or args.get("path")
    if not isinstance(path, str) or not path or "\x00" in path or len(path) > 4096:
        return error("Invalid file path")
    file = shlex.quote(path)
    if tool == "read_file":
        result = await environment.exec(f'test -f {file} && head -c {RAW_LIMIT + 1} -- {file}', timeout_sec=8)
        if result.return_code:
            return error("Could not read file in the Harbor sandbox")
        text = result.stdout or ""
        try:
            offset = max(0, int(args.get("offset") or 0))
            limit = min(2000, max(1, int(args.get("limit") or 2000)))
        except (ValueError, TypeError):
            return error("Invalid line range")
        lines = text.splitlines(keepends=True)
        content = "".join(lines[offset:offset + limit])[:RAW_LIMIT]
        return {"success": True, "data": {"content": content, "file_path": path, "line_count": len(lines),
                                          "truncated": len(text) > RAW_LIMIT}}
    if tool == "edit_file":
        previous, replacement = args.get("old_string"), args.get("new_string")
        if any(not isinstance(text, str) or "\x00" in text or len(text.encode()) > RAW_LIMIT
               for text in (previous, replacement)):
            return error("Harbor edit_file supports bounded UTF-8 text")
        command = shlex.join(["python3", "-c", EDIT, path, previous, replacement,
                             "1" if args.get("replace_all") else "0"])
        result = await environment.exec(command, timeout_sec=8)
        if result.return_code:
            return error((result.stderr or "Could not edit Harbor file")[:500])
        outcome = result.stdout.strip()
        created = outcome == "created"
        return {"success": True, "data": {"file_path": path, "created": created,
                                          "replacements": 0 if created else int(outcome)}}
    content = args.get("content")
    if not isinstance(content, str) or "\x00" in content or len(content.encode()) > RAW_LIMIT:
        return error("Harbor write_file supports bounded UTF-8 text")
    result = await environment.exec(
        f'if test -e {file}; then printf update; else printf create; fi; printf %s {shlex.quote(content)} > {file}',
        timeout_sec=8,
    )
    if result.return_code:
        return error("Could not write file in the Harbor sandbox")
    return {"success": True, "data": {"file_path": path, "type": result.stdout,
                                      "created": result.stdout == "create", "bytes_written": len(content.encode())}}


class EnterpriseDeviceOptions(AgentOptions):
    benchmark_skill: dict | None = None
    device_agent: str | None = None


class JiuwenEnterprise(BaseAgent):
    capabilities = AgentCapabilities(skills=True)
    options_model = EnterpriseDeviceOptions

    @staticmethod
    def name():
        return AGENT

    def version(self):
        return "1"

    async def setup(self, environment):
        if getattr(self.options, "device_agent", None):
            await probe_device(environment, [])
            return
        if self.mcp_servers or (self.skills_dir and not getattr(self.options, "benchmark_skill", None)):
            raise ValueError("This Harbor adapter supports the authorized enterprise Agent tools only")
        self.config = configuration(os.environ.get("INSIGHT_HARBOR_ENTERPRISE_AGENT"))
        ready = await self.request("ready", {})
        if ready.get("version") != RELAY_VERSION:
            raise ValueError("Enterprise Harbor relay version is incompatible")
        if isinstance(self.options, ReliableJiuwenEnterpriseOptions) and ready.get("reliabilityVersion") != RELIABILITY_VERSION:
            raise ValueError("Enterprise Harbor relay must be upgraded for reliability evaluation")

    async def request(self, action, data, retry=False):
        for attempt in range(2 if retry else 1):
            try:
                return await asyncio.to_thread(post, self.config["url"], self.config["clientToken"], action, data, 5)
            except HTTPError as exc:
                if exc.code not in (502, 503, 504) or not retry or attempt:
                    raise RuntimeError(FAILURE) from None
                await asyncio.sleep(0.2)
            except (OSError, HTTPException, ValueError):
                if not retry or attempt:
                    raise RuntimeError(FAILURE) from None
                await asyncio.sleep(0.2)

    async def run(self, instruction, environment, context):
        if getattr(getattr(self, "options", None), "device_agent", None):
            args = [self.options.device_agent, self.model_name or ""]
            return await run_device(environment, args, instruction, self.logs_dir, skills_dir=self.skills_dir)
        if not self.model_name or not self.context_id:
            raise ValueError("Harbor requires a model and Trial ID for the enterprise Agent")
        directory = await environment.exec("pwd -P", timeout_sec=8)
        if directory.return_code != 0:
            raise RuntimeError("Could not read the Harbor working directory")
        cwd = workspace_directory((directory.stdout or "").removesuffix("\n"))
        trial = str(self.context_id)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        options = getattr(self, "options", None)
        pinned = getattr(options, "benchmark_skill", None)
        loaded = False
        if pinned:
            instruction, entry, markdown = await benchmark_skill.prepare(self, environment, instruction, "read_file")
        hooks = None
        if isinstance(options, ReliableJiuwenEnterpriseOptions):
            def record(event):
                with (self.logs_dir / "hooks.jsonl").open("a", encoding="utf-8") as stream:
                    stream.write(json.dumps(event, ensure_ascii=False) + "\n")

            hooks = HookRuntime(self.logs_dir.parent.name, options.reliability_rules, record, DEFAULT_FEEDBACK_LIMIT)
        journal = Journal(self.logs_dir / "enterprise-tool-receipts.sqlite3")
        node = await asyncio.create_subprocess_exec(
            "node", str(Path(__file__).with_name("jiuwen_enterprise_ws.cjs")),
            self.config["agentId"], self.model_name,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            limit=2 * 1024 * 1024,
        )
        binding = None
        successful = False
        probe_path = f"/tmp/insight-harbor-{token_hex(16)}"
        challenge = token_hex(32)
        verified = False

        async def send(data):
            node.stdin.write(json.dumps(data, ensure_ascii=False).encode() + b"\n")
            await node.stdin.drain()

        async def receive():
            line = await node.stdout.readline()
            if not line:
                raise RuntimeError("Enterprise Agent connection closed")
            return json.loads(line)

        async def execute_operation(operation):
            """Dispatch a Rail hook or a real sandbox tool exactly once through the Trial journal."""
            nonlocal loaded
            if "event" not in operation:
                result = await sandbox_tool(environment, operation)
                if pinned and result["success"] and operation["tool"] == "read_file":
                    args = operation["args"]
                    loaded |= benchmark_skill.check_read(operation["tool"], args.get("file_path") or args.get("path"),
                                                         entry, result["data"].get("content"), markdown)
                return result
            if hooks is None:
                raise RuntimeError("Unexpected reliability event on an ordinary Benchmark Trial")
            return hooks.dispatch(operation["event"])

        async def do_round():
            nonlocal verified
            await send({"content": instruction})
            final = asyncio.create_task(receive())
            deadline = monotonic() + 25
            preflight_error = ("Enterprise Harbor reliability preflight was not verified"
                               if hooks is not None else "Enterprise Harbor Rail did not confirm preflight")
            try:
                while not final.done():
                    if not verified and monotonic() >= deadline:
                        raise RuntimeError(preflight_error)
                    operation = (await self.request("poll", binding, retry=True))["operation"]
                    if operation is None:
                        continue
                    if operation["session"] != binding["session"] or operation["trial"] != trial:
                        raise RuntimeError("Enterprise Harbor session does not match this Trial")
                    if operation.get("probe"):
                        if (operation["tool"] != "read_file" or operation["args"] != {"file_path": probe_path}):
                            raise RuntimeError("Enterprise Harbor binding verification failed before dispatch")
                        result = await sandbox_tool(environment, operation)
                        if result.get("success") is not True or result.get("data", {}).get("content") != challenge:
                            raise RuntimeError("Enterprise Harbor binding verification failed before dispatch")
                        cleanup = await environment.exec(f'unlink {probe_path}', timeout_sec=8)
                        if cleanup.return_code:
                            raise RuntimeError("Could not remove Harbor binding verification file")
                        if hooks is not None:
                            hooks.dispatch({"hook": "bridge.ready", "payload": {
                                "host": AGENT, "pid": os.getpid(), "scope": "enterprise_rail",
                            }})
                        reply = {"success": True}
                    else:
                        if not verified:
                            raise RuntimeError("Enterprise Harbor binding verification failed before dispatch")
                        reply = await journal.run(operation, execute_operation)
                    await self.request("complete", {**binding, "call": operation["call"], "result": reply}, retry=True)
                    if operation.get("probe"):
                        verified = True
                output = await final
                if not verified:
                    raise RuntimeError(preflight_error)
                final_text = output.get("final", "")
                if final_text.strip() in (FAILURE, "HARBOR_TOOL_UNAVAILABLE"):
                    raise RuntimeError(final_text.strip())
                if output.get("failed") or not final_text:
                    raise RuntimeError("Enterprise Agent round failed")
                if pinned:
                    benchmark_skill.attest(self, loaded)
                return final_text, output.get("requestId")
            finally:
                final.cancel()
                await asyncio.gather(final, return_exceptions=True)

        try:
            hello = await asyncio.wait_for(receive(), timeout=25)
            session = hello.get("session")
            if not session:
                reasons = {
                    "no_node": "Enterprise session has no available node",
                    "timeout": "Enterprise session creation timed out",
                    "connection": "Enterprise session connection failed",
                    "agent_unavailable": "Enterprise Agent or model unavailable",
                    "rail_unavailable": "Enterprise Benchmark Rail is not enabled",
                }
                raise RuntimeError(reasons.get(hello.get("reason"), "Unable to create an authorized enterprise Agent session"))
            route = trace_registration(session)
            receipt = await self.request("bind", {
                "session": session, "trial": trial, "probe": probe_path, "cwd": cwd, "reliability": hooks is not None,
                **route,
            })
            binding = {"session": session, "lease": receipt["lease"]}
            if route and receipt.get("traceRoute") != route["traceRoute"]:
                raise RuntimeError("Enterprise relay did not confirm the Trace route")
            probe = await environment.exec(f'umask 077 && printf %s {challenge} > {probe_path}', timeout_sec=8)
            if probe.return_code:
                raise RuntimeError("Could not prepare Harbor binding verification")
            final, request_id = await do_round()
            reference = {"sessionId": session, "trialId": trial}
            if request_id:
                try:
                    reference["requestId"] = str(UUID(request_id))
                except (ValueError, TypeError, AttributeError):
                    self.logger.warning("Enterprise Agent returned an invalid Trace request ID")
            (self.logs_dir / "enterprise-session.json").write_text(json.dumps(reference))
            (self.logs_dir / "enterprise-final.txt").write_text(final)
            successful = True
        finally:
            if binding is not None:
                try:
                    await self.request("close", binding)
                except RuntimeError:
                    self.logger.warning("Could not close enterprise Harbor relay lease")
            try:
                if not successful and node.returncode is None:
                    try:
                        await send({"cancel": True})
                        await asyncio.wait_for(node.wait(), timeout=11)
                    except (TimeoutError, BrokenPipeError, ConnectionResetError):
                        pass
            finally:
                if node.returncode is None:
                    node.terminate()
                    await node.wait()
                journal.db.close()


class ReliableJiuwenEnterpriseOptions(AgentOptions):
    """Frozen perturbation rules for a single enterprise Trial."""

    reliability_condition: str
    reliability_rules: list[dict] = Field(default_factory=list)


class ReliableJiuwenEnterprise(JiuwenEnterprise):
    """Use the same enterprise sandbox and Trace identity with Trial-scoped perturbations."""

    options_model = ReliableJiuwenEnterpriseOptions

    @staticmethod
    def name():
        return "reliable-jiuwenswarm-enterprise"
