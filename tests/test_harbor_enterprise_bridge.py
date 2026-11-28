"""Regression coverage for the enterprise Trial relay and sandbox tools."""

import asyncio
import json
import shlex
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
from urllib.error import HTTPError
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from tempfile import TemporaryDirectory
from threading import Thread
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "harbor"))
from enterprise_rail.sandbox_search import search
from enterprise_rail.bridge import FAILURE, PREFLIGHT_CALL, Handler, Relay, post, session_marker

try:
    from jiuwen_enterprise_agent import JiuwenEnterprise, Journal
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
                binding = {"session": "web_test", "lease": post(url, client, "bind", {
                    "session": "web_test", "trial": "trial-1", "probe": "/tmp/insight-harbor-" + "a" * 32,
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
                    self.assertEqual(pending.result(), {"verified": True})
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
                # The same report can be submitted twice, and retries by either side
                # replay the original response while leaving the file untouched.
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
        async def run_case(root, wrong_sandbox):
            client_token, rail_token = "c" * 32, "r" * 32
            relay = Relay(root, client_token, rail_token)
            request_id = "ca4b2b82-6823-4fd9-8d6c-ed07d3be3396"
            outgoing = []
            model_inputs = []
            probe = {}
            messages = asyncio.Queue()
            messages.put_nowait(b'{"session":"web_test"}\n')

            async def run_first_model(instruction):
                status, result = await asyncio.to_thread(
                    relay.dispatch, "preflight", rail_token, {"session": "web_test"})
                if status == 200 and result == {"verified": True}:
                    self.assertFalse(probe)
                    model_inputs.append(instruction)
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
                if command.startswith("umask "):
                    parts = shlex.split(command)
                    probe[parts[-1]] = parts[-3]
                    return SimpleNamespace(return_code=0)
                self.assertEqual(command.split()[0], "unlink")
                del probe[command.split()[1]]
                return SimpleNamespace(return_code=0)

            async def read_file(environment, operation):
                content = probe[operation["args"]["file_path"]]
                return {"success": True, "data": {"content": "wrong value" if wrong_sandbox else content}}

            adapter = SimpleNamespace(model_name="model", context_id="trial-1", logs_dir=root / "logs",
                                      config={"agentId": "enterprise"}, request=request)
            environment = SimpleNamespace(exec=execute)
            with patch("jiuwen_enterprise_agent.asyncio.create_subprocess_exec", return_value=Node()), \
                    patch("jiuwen_enterprise_agent.sandbox_tool", side_effect=read_file):
                if wrong_sandbox:
                    with self.assertRaisesRegex(RuntimeError, "binding verification failed"):
                        await JiuwenEnterprise.run(adapter, "actual task", environment, None)
                else:
                    await JiuwenEnterprise.run(adapter, "actual task", environment, None)
            self.assertEqual(outgoing, ["actual task"])
            self.assertEqual(model_inputs, [] if wrong_sandbox else ["actual task"])
            if not wrong_sandbox:
                receipt = json.loads((adapter.logs_dir / "enterprise-session.json").read_text())
                self.assertEqual(receipt, {"sessionId": "web_test", "trialId": "trial-1", "requestId": request_id})

        for wrong_sandbox in (False, True):
            with self.subTest(wrong_sandbox=wrong_sandbox), TemporaryDirectory() as tmp:
                asyncio.run(run_case(Path(tmp), wrong_sandbox))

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
