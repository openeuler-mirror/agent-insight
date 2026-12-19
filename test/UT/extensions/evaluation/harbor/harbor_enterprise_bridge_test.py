"""Regression coverage for the enterprise Trial relay and sandbox tools."""

import asyncio
import hashlib
import hmac
import json
import os
import shlex
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
from urllib.error import HTTPError
from uuid import uuid4
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from tempfile import TemporaryDirectory
from threading import Thread
import sys
import unittest

HARBOR_DIR = Path(__file__).resolve().parents[5] / "extensions" / "evaluation" / "benchmarks" / "harbor"
sys.path.insert(0, str(HARBOR_DIR))
from enterprise_rail.sandbox_search import search
from enterprise_rail.bridge import FAILURE, HOOK_PREFIX, PREFLIGHT_CALL, RELIABILITY_VERSION, Handler, Relay, post, session_marker
from reliability import condition_rules
from reliability.evidence import sha, summarize

try:
    from jiuwen_enterprise_agent import JiuwenEnterprise, Journal, ReliableJiuwenEnterpriseOptions
except ModuleNotFoundError as exc:
    if exc.name != "harbor":
        raise
    Journal = None


class DroppingHandler(Handler):
    drop = False

    def send_response(self, code, message=None):
        if self.path == "/invoke" and type(self).drop and code == 200:
            type(self).drop = False
            raise BrokenPipeError("Simulated lost Rail response after recording the outcome")
        super().send_response(code, message)


class EnterpriseRailFeedbackTest(unittest.IsolatedAsyncioTestCase):
    async def test_parallel_tool_context_reports_only_the_actual_model_window(self):
        try:
            from enterprise_rail.rail import InsightHarborWorkspaceRail
            from openjiuwen.core.foundation.llm import ToolMessage
        except ModuleNotFoundError as exc:
            if exc.name == "openjiuwen":
                self.skipTest("requires the JiuwenSwarm SDK")
            raise

        session = SimpleNamespace(get_session_id=lambda: "session")
        ctx = SimpleNamespace(agent=SimpleNamespace(system_prompt_builder=SimpleNamespace(get_section=lambda _: None,
                                 add_section=lambda _: None)), session=session, extra={}, inputs=SimpleNamespace(tools=[], response=None, messages=[]))
        rail = InsightHarborWorkspaceRail()
        with patch("enterprise_rail.rail.settings", return_value={"url": "unused", "railToken": "unused"}):
            rail.init(None)
        rail.is_evaluation = lambda ctx: True
        with patch("enterprise_rail.rail.post", return_value={"verified": True, "reliability": True, "cwd": "/app"}), \
                patch.object(rail, "hook") as hook:
            await rail.before_model_call(ctx)
            # The SDK copies the context dictionary when launching parallel tool calls.
            tool_ctx = SimpleNamespace(session=session, extra=dict(ctx.extra))
            for call in ("visible", "omitted"):
                await rail.applied(tool_ctx, call, "read_file", {"intervention_id": call}, "replacement")
            await rail.after_model_call(ctx)
            self.assertEqual(hook.await_count, 2)
            ctx.inputs.response = SimpleNamespace()
            ctx.inputs.messages = [ToolMessage(content="replacement", tool_call_id="visible")]
            await rail.after_model_call(ctx)
            ctx.inputs.messages = [ToolMessage(content="replacement", tool_call_id="omitted")]
            await rail.after_model_call(ctx)
            feedback = [call.kwargs["call_id"] for call in hook.await_args_list if call.args[1] == "model.feedback"]
            self.assertEqual(feedback, ["visible"])


class EnterpriseSearchTest(unittest.TestCase):
    def test_sessions_search_only_their_own_workspace(self):
        with TemporaryDirectory() as tmp:
            for marker in ("left", "right"):
                root = Path(tmp, marker)
                (root / "src").mkdir(parents=True)
                (root / "src" / (marker + ".py")).write_text("identity=" + marker)
            for marker in ("left", "right"):
                root = Path(tmp, marker)
                args = {"path": str(root), "pattern": "**/*.{py,txt}"}
                result = search("glob", args)
                self.assertEqual(result["filenames"], [f"src/{marker}.py"])
                self.assertEqual(result["matching_files"], [str(root.resolve() / result["filenames"][0])])
                args.update(pattern="IDENTITY=", ignore_case=True, glob="*.py")
                for mode in ("content", "count", "files_with_matches"):
                    with self.subTest(marker=marker, mode=mode):
                        result = search("grep", dict(args, output_mode=mode))
                        self.assertEqual(result["exit_code"], 0)
                        self.assertIn(f"src/{marker}.py", result["stdout"])
                        if mode == "content":
                            self.assertIn("identity=" + marker, result["content"])
                        if mode == "count":
                            self.assertEqual(result["numMatches"], 1)

    def test_no_matches_truncation_and_literal_arguments(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for i in range(104):
                (root / f"file-{i:03}.txt").touch()
            files = search("glob", {"pattern": "*.txt", "path": tmp})
            self.assertEqual(files["filenames"], [f"file-{i:03}.txt" for i in range(100)])
            self.assertTrue(files["truncated"])
            args = {"path": tmp, "pattern": "-e; touch injected"}
            self.assertEqual(search("grep", args)["exit_code"], 1)
            self.assertFalse((root / "injected").exists())
            with patch("enterprise_rail.sandbox_search.shutil.which", return_value=None):
                with self.assertRaisesRegex(ValueError, "ripgrep"):
                    search("grep", dict(args, multiline=True))


@unittest.skipIf(Journal is None, "requires the Harbor Python runtime")
class EnterpriseRelayTest(unittest.TestCase):
    def test_committed_write_is_not_replayed_after_lost_response(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            client, rail = "c" * 32, "r" * 32
            server = ThreadingHTTPServer(("127.0.0.1", 0), DroppingHandler)
            server.relay = Relay(root, client, rail)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = f"http://127.0.0.1:{server.server_port}"
            journal = Journal(root / "journal.sqlite")
            answer = root / "answer.txt"

            async def write(op):
                with answer.open("a") as f:
                    f.write(op["args"]["content"])
                return {"success": True, "data": {"created": True, "bytes_written": 6}}

            try:
                with patch.dict(os.environ, {"NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}):
                    binding = {"session": "web_test", "lease": post(url, client, "bind", {
                        "session": "web_test", "trial": "trial-1", "cwd": "/app", "probe": "/tmp/insight-harbor-" + "a" * 32,
                    }, 2)["lease"]}
                    call = {"session": "web_test", "call": "tool-1", "tool": "write_file",
                            "args": {"file_path": "answer.txt", "content": "marker"}}
                    with self.assertRaises(HTTPError) as blocked:
                        post(url, rail, "invoke", call, 2)
                    self.assertEqual(blocked.exception.code, 409)
                    with ThreadPoolExecutor() as pool:
                        pending = pool.submit(post, url, rail, "preflight", {"session": binding["session"]}, 4)
                        probe = post(url, client, "poll", binding, 2)["operation"]
                        self.assertEqual(probe, {
                            "session": "web_test", "trial": "trial-1", "call": PREFLIGHT_CALL, "tool": "read_file",
                            "args": {"file_path": "/tmp/insight-harbor-" + "a" * 32}, "probe": True,
                        })
                        self.assertFalse(pending.done())
                        post(url, client, "complete", {**binding, "call": PREFLIGHT_CALL, "result": {"success": True}}, 2)
                        self.assertEqual(pending.result(), {"verified": True, "cwd": "/app"})
                    DroppingHandler.drop = True
                    with ThreadPoolExecutor() as pool:
                        pending = pool.submit(post, url, rail, "invoke", call, 4)
                        operation = post(url, client, "poll", binding, 2)["operation"]
                        self.assertEqual(operation["trial"], "trial-1")
                        result = asyncio.run(journal.run(operation, write))
                        done = {**binding, "call": call["call"], "result": result}
                        post(url, client, "complete", done, 2)
                        with self.assertRaises(RemoteDisconnected):
                            pending.result()
                    self.assertEqual(post(url, rail, "invoke", call, 2), result)
                    self.assertEqual(post(url, client, "complete", done, 2), {})
                    self.assertEqual(asyncio.run(journal.run(operation, write)), result)
                    self.assertEqual(answer.read_text(), "marker")
                    post(url, client, "close", binding, 2)
                    self.assertTrue(session_marker(root, binding["session"]).is_file())
            finally:
                journal.db.close()
                server.shutdown()
                thread.join()
                server.server_close()

    def test_first_chat_is_task_and_model_waits_for_verified_sandbox(self):
        async def run_case(root, wrong_sandbox, condition, current_rail, feedback_visible):
            client_token, rail_token = "c" * 32, "r" * 32
            relay = Relay(root, client_token, rail_token)
            request_id = "ca4b2b82-6823-4fd9-8d6c-ed07d3be3396"
            project = "http://example.test:3002/v1/projects/default"
            token = hmac.new(b"device-key", ("jiuwen-trace-v1\n" + project).encode(), hashlib.sha256).hexdigest()
            route = hashlib.sha256(token.encode()).hexdigest()
            target = root / f"trace-target-{route}.json"
            target.write_text(json.dumps({"token": "device-key", "project": project, "endpoint": project + "/observation/otlp/v1/traces"}))
            target.chmod(0o600)
            valid = {"session": "web_test", "traceRoute": route,
                     "traceProof": hmac.new(token.encode(), b"web_test", hashlib.sha256).hexdigest()}
            self.assertEqual(relay.dispatch("trace", client_token, valid)[0], 403)
            (root / "trace-routing-v1.ready").touch(mode=0o600)
            for auth in (client_token, rail_token):
                self.assertEqual(relay.dispatch("trace", auth, {
                    "session": "web_test", "traceRoute": route, "traceProof": "0" * 64,
                })[0], 403)
            marker = root / "sessions" / ("trace-" + hashlib.sha256(b"web_test").hexdigest())
            self.assertFalse(marker.exists())
            outgoing = []
            model_inputs = []
            probe = {}
            messages = asyncio.Queue()
            messages.put_nowait(b'{"session":"web_test"}\n')

            executed = []

            async def rail(action, data):
                return await asyncio.to_thread(relay.dispatch, action, rail_token, {"session": "web_test", **data})

            async def emit(name, payload):
                status, reply = await rail("hook", {"call": HOOK_PREFIX + uuid4().hex, "event": {
                    "hook": name, "tool": "read_file", "call_id": "tool-1", "payload": payload,
                }})
                self.assertEqual(status, 200)
                return reply

            async def run_first_model(instruction):
                self.assertEqual(json.loads(marker.read_text())["route"], route)
                status, result = await rail("preflight", {"reliabilityVersion": RELIABILITY_VERSION} if current_rail else {})
                if status != 200:
                    messages.put_nowait(b'{"failed": true}\n')
                    return
                self.assertFalse(probe)
                model_inputs.append(instruction)
                if condition:
                    before = await emit("tool.before", {})
                    if before["action"] == "error":
                        decision, text = before, before["message"]
                    else:
                        status, reply = await rail("invoke", {"call": "tool-1", "tool": "read_file", "args": {
                            "file_path": "source.txt",
                        }})
                        self.assertEqual(status, 200)
                        text = reply["data"]["content"]
                        decision = await emit("tool.after", {"text": text})
                        if decision["action"] == "replace":
                            text = decision["payload"]["text"]
                    if decision["action"] != "continue":
                        await emit("host.applied", {"intervention_id": decision["intervention_id"],
                                                   "feedback_sha256": sha(text)})
                        if feedback_visible:
                            await emit("model.feedback", {"feedback_sha256": sha(text)})
                messages.put_nowait(json.dumps({"final": "answer", "requestId": request_id}).encode())

            class Node:
                returncode = None
                background = None
                stdout = SimpleNamespace(readline=messages.get)

                @property
                def stdin(self):
                    return self

                def write(self, data):
                    command = json.loads(data)
                    if "content" in command:
                        outgoing.append(command["content"])
                        self.background = asyncio.create_task(run_first_model(command["content"]))

                async def drain(self):
                    pass

                def terminate(self):
                    self.returncode = 0

                async def wait(self):
                    if self.background:
                        await self.background
                    self.returncode = 0

            async def request(action, data, retry=False):
                status, result = await asyncio.to_thread(relay.dispatch, action, client_token, data)
                self.assertEqual(status, 200)
                return result

            async def execute(command, timeout_sec):
                if command == "pwd -P":
                    return SimpleNamespace(return_code=0, stdout="/app\n")
                if command.startswith("umask "):
                    parts = shlex.split(command)
                    probe[parts[-1]] = parts[-3]
                    return SimpleNamespace(return_code=0)
                self.assertEqual(command.split()[0], "unlink")
                del probe[command.split()[1]]
                return SimpleNamespace(return_code=0)

            async def read_file(environment, operation):
                if not operation.get("probe"):
                    executed.append(operation["call"])
                    return {"success": True, "data": {"content": "example result"}}
                content = probe[operation["args"]["file_path"]]
                return {"success": True, "data": {"content": "wrong value" if wrong_sandbox else content}}

            rules = condition_rules(condition) if condition else []
            options = ReliableJiuwenEnterpriseOptions(
                reliability_condition=condition, reliability_rules=rules,
            ) if condition else None
            adapter = SimpleNamespace(model_name="model", context_id="trial-1", logs_dir=root / "trial-1" / "agent",
                                      config={"agentId": "enterprise"}, request=request, options=options)
            environment = SimpleNamespace(exec=execute)
            with patch.dict(os.environ, INSIGHT_HARBOR_TRACE_TOKEN=token), \
                    patch("jiuwen_enterprise_agent.asyncio.create_subprocess_exec", return_value=Node()), \
                    patch("jiuwen_enterprise_agent.sandbox_tool", side_effect=read_file):
                if wrong_sandbox:
                    with self.assertRaisesRegex(RuntimeError, "binding verification failed"):
                        await JiuwenEnterprise.run(adapter, "actual task", environment, None)
                elif condition and not current_rail:
                    with self.assertRaisesRegex(RuntimeError, "reliability preflight was not verified"):
                        await JiuwenEnterprise.run(adapter, "actual task", environment, None)
                else:
                    await JiuwenEnterprise.run(adapter, "actual task", environment, None)
            self.assertEqual(outgoing, ["actual task"])
            if wrong_sandbox or (condition and not current_rail):
                self.assertEqual(model_inputs, [])
                self.assertFalse((adapter.logs_dir / "hooks.jsonl").exists())
                return
            self.assertEqual(model_inputs, ["actual task"])
            receipt = json.loads((adapter.logs_dir / "enterprise-session.json").read_text())
            self.assertEqual(receipt, {"sessionId": "web_test", "trialId": "trial-1", "requestId": request_id})
            if condition:
                summary = summarize(adapter.logs_dir, condition, rules)
                self.assertTrue(summary["complete"])
                self.assertEqual(summary["tools"], ["read_file"])
                self.assertEqual(summary["strict"], condition == "normal" or feedback_visible)
                self.assertEqual(summary["decided"], int(condition != "normal"))
                self.assertEqual(summary["modelFeedbackConfirmed"], int(condition != "normal" and feedback_visible))
                self.assertEqual(executed, [] if condition == "tool-timeout" else ["tool-1"])
            else:
                self.assertFalse((adapter.logs_dir / "hooks.jsonl").exists())

        for args in ((False, None, False, False), (True, None, False, False),
                     (False, "normal", True, False), (False, "tool-timeout", True, True),
                     (False, "text-envelope", True, True), (False, "text-envelope", True, False),
                     (False, "normal", False, False)):
            with self.subTest(case=args), TemporaryDirectory() as tmp:
                asyncio.run(run_case(Path(tmp), *args))

    def test_uncertain_operation_after_restart_is_not_reexecuted(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "journal.sqlite"
            op = {"call": "tool-1", "tool": "write_file", "args": {}}
            journal = Journal(path)

            async def interrupted(_):
                raise ConnectionResetError()

            with self.assertRaises(ConnectionResetError):
                asyncio.run(journal.run(op, interrupted))
            journal.db.close()

            async def unexpected(_):
                self.fail("An uncertain write must not be executed again")

            restored = Journal(path)
            try:
                self.assertEqual(asyncio.run(restored.run(op, unexpected)), {"success": False, "error": FAILURE})
            finally:
                restored.db.close()
