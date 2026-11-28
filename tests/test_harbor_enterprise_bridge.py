"""Regression coverage for a write whose bridge response is lost."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "harbor"))
from enterprise_rail.bridge import FAILURE, Handler, Relay, post, session_marker

try:
    from jiuwen_enterprise_agent import Journal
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
                with ThreadPoolExecutor() as pool:
                    probe = {**call, "call": "probe-1", "tool": "read_file",
                             "args": {"file_path": "/tmp/insight-harbor-" + "a" * 32}}
                    pending = pool.submit(post, url, rail, "invoke", probe, 4)
                    self.assertTrue(post(url, client, "poll", binding, 2)["operation"]["probe"])
                    post(url, client, "complete", {**binding, "call": "probe-1",
                                                  "result": {"success": True}}, 2)
                    self.assertTrue(pending.result()["probe"])
                post(url, client, "activate", binding, 2)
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
                self.assertEqual(post(url, rail, "invoke", call, 2), {**result, "probe": False})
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
