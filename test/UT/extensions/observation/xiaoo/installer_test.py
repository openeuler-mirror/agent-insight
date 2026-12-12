import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import threading
import tomllib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[5]
BUILDER = ROOT / "deploy/collectors/build-xiaoo.mjs"
TOKEN = "xiaoo-fixture-personal-key"
ROUTE = "/v1/projects/isolated/observation/otlp/v1/traces"


def build(out):
    subprocess.run(["node", str(BUILDER), str(out)], check=True, capture_output=True, text=True)
    return json.loads((out / "manifest.json").read_text())


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        self.server.requests.append((self.path, dict(self.headers), json.loads(data)))
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_args):
        pass


class InstallerTest(unittest.TestCase):
    def test_builder_preserves_other_registrations_and_installs_scoped_collector(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            out = root / "release"
            out.mkdir()
            existing_asset = {"key": "existing", "path": "unrelated.txt"}
            (out / "manifest.json").write_text(json.dumps({"version": 1, "installers": [], "assets": [existing_asset]}))
            manifest = build(out)
            self.assertEqual(build(out), manifest)
            self.assertIn(existing_asset, manifest["assets"])
            self.assertIn({"key": "xiaoo-collector", "path": "xiaoo-collector.py"}, manifest["assets"])
            installer, mac = manifest["installers"]
            self.assertEqual(mac, dict(installer, platform="macos"))
            self.assertEqual({key: installer[key] for key in ("variant", "platform", "frameworks")},
                             {"variant": "standard", "platform": "linux", "frameworks": ["xiaoo"]})

            insight = root / "installation's home"
            xdg = root / "config"
            config = xdg / "xiaoo" / "config.toml"
            config.parent.mkdir(parents=True)
            legacy = root / "previous insight" / "xiaoo-trace-collector" / "plugin.json"
            legacy.parent.mkdir(parents=True)
            legacy_runtime = legacy.with_name("hooker_main.py")
            legacy_manifest = json.dumps([
                {"id": "insight_xiaoo_" + name, "hook_point": hook,
                 "command": "exec python3 " + shlex.quote(str(legacy_runtime)) + " " + name}
                for name, hook in (("chat_received", "*.Chat.message.received"),
                                   ("tool_post", "*.Tool.*.post"),
                                   ("llm_complete_post", "*.Llm.complete.post"),
                                   ("session_state", "*.Session.lifecycle.state"))
            ])
            legacy.write_text(legacy_manifest)
            legacy_runtime.write_text("# Previous managed xiaoO collector")
            queue = legacy.parent / "queue.json"
            queue.write_text("preserve original queues")
            relocated = root / "other insight" / "xiaoo-trace-collector" / "plugin.json"
            relocated.parent.mkdir(parents=True)
            relocated_runtime = relocated.with_name("collector.py")
            relocated_runtime.write_bytes((out / "xiaoo-collector.py").read_bytes())
            relocated_manifest = subprocess.check_output([sys.executable, str(relocated_runtime), "manifest"], text=True)
            relocated.write_text(relocated_manifest)
            unrelated = root / "custom" / "xiaoo-trace-collector" / "plugin.json"
            unrelated.parent.mkdir(parents=True)
            unrelated.write_text('[]')
            old = ('[runtime]\r\nplugins = ["keep-runtime"] # different table\r\n'
                   '\r\n[hooker] # hooks\r\nplugins = [\r\n'
                   '  "/keep/existing.json", # keep this comment\r\n'
                   f'  {json.dumps(str(unrelated))},\r\n'
                   f'  {json.dumps(str(relocated))},\r\n'
                   f'  {json.dumps(str(legacy))}\r\n]\r\n'
                   '\r\n[other]\r\nvalue = true\r\n')
            config.write_bytes(old.encode())
            config.chmod(0o640)
            with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as receiver:
                receiver.requests = []
                thread = threading.Thread(target=receiver.serve_forever, daemon=True)
                thread.start()
                origin = f"http://127.0.0.1:{receiver.server_port}"
                env = {"PATH": os.environ["PATH"], "XDG_CONFIG_HOME": str(xdg), "AGENT_INSIGHT_HOME": str(insight),
                       "AGENT_INSIGHT_PLATFORM_URL": origin, "AGENT_INSIGHT_OTLP_TRACES_URL": origin + ROUTE,
                       "AGENT_INSIGHT_API_KEY": TOKEN, "AGENT_INSIGHT_CAPTURE_TOKEN": TOKEN}
                try:
                    command = ["bash", str(out / installer["path"])]
                    platform = "http://platform.example.test:3000"
                    first = subprocess.run(command, check=True, capture_output=True, env={
                        **env, "AGENT_INSIGHT_PLATFORM_URL": platform, "AGENT_INSIGHT_OTLP_TRACES_URL": platform + ROUTE,
                    })
                    settings = insight / "xiaoo-trace-collector" / "connection.json"
                    self.assertEqual(json.loads(settings.read_text()), {"endpoint": platform + ROUTE, "token": TOKEN})
                    updated = config.read_bytes()
                    subprocess.run(command, check=True, capture_output=True, env=env)
                    self.assertNotIn(TOKEN.encode(), first.stdout + first.stderr)
                    self.assertNotIn(TOKEN.encode(), updated)
                    self.assertEqual(config.read_bytes(), updated)
                    self.assertEqual(config.stat().st_mode & 0o777, 0o640)
                    plugin = (insight / "xiaoo-trace-collector" / "plugin.json").resolve()
                    self.assertEqual(settings.stat().st_mode & 0o777, 0o600)
                    self.assertNotIn(TOKEN, plugin.read_text())
                    self.assertEqual(tomllib.loads(updated.decode()), {
                        "runtime": {"plugins": ["keep-runtime"]},
                        "hooker": {"plugins": [str(plugin), "/keep/existing.json", str(unrelated)]},
                        "other": {"value": True},
                    })
                    self.assertIn(b"# keep this comment\r\n", updated)
                    self.assertEqual(legacy.read_text(), legacy_manifest)
                    self.assertEqual(relocated.read_text(), relocated_manifest)
                    self.assertEqual(queue.read_text(), "preserve original queues")
                    hooks = json.loads(plugin.read_text())
                    by_point = {item["hook_point"]: item["command"] for item in hooks}
                    self.assertEqual(set(by_point), {"*.Chat.message.received", "*.Llm.complete.pre", "*.Llm.complete.post",
                                                     "*.Tool.*.pre", "*.Tool.*.post",
                                                     "*.Session.lifecycle.state"})
                    runtime_env = {"PATH": os.environ["PATH"]}

                    def hook(point, event):
                        command = shlex.split(by_point[point])
                        self.assertEqual(command[0], "exec")
                        completed = subprocess.run(command[1:], input=json.dumps(event), text=True, capture_output=True,
                                                   env=runtime_env, check=True)
                        return json.loads(completed.stdout)

                    hook("*.Chat.message.received", {"agent_id": "root", "session_id": "isolated-session",
                                                    "message": {"blocks": [{"text": "test request"}]}})
                    self.assertEqual(hook("*.Tool.*.pre", {}), {"result": "allow"})
                    self.assertEqual(hook("*.Llm.complete.pre", {"agent_id": "root",
                        "metadata": {"trace_id": "native", "span_id": "request"}}), {"result": "accept"})
                    hook("*.Llm.complete.post", {"agent_id": "root",
                                                 "metadata": {"trace_id": "native", "span_id": "reply", "parent_span_id": "request"},
                                                 "response": {"message": {"text": "test response", "stop_reason": "end_turn"}}})
                    self.assertEqual(hook("*.Session.lifecycle.state", {"agent_id": "root", "session_id": "isolated-session",
                                                                       "state": "idle"}), {"result": "ack"})
                    (path, headers, body), = receiver.requests
                    self.assertEqual(path, ROUTE)
                    self.assertEqual(headers["Authorization"], "Bearer " + TOKEN)
                    self.assertTrue(headers["Idempotency-Key"])
                    spans = body["resourceSpans"][0]["scopeSpans"][0]["spans"]
                    self.assertEqual([item["name"] for item in spans], ["root", "chat unknown"])
                    self.assertLess(int(spans[1]["startTimeUnixNano"]), int(spans[1]["endTimeUnixNano"]))
                    self.assertEqual(spans[1]["parentSpanId"], spans[0]["spanId"])
                finally:
                    receiver.shutdown()
                    thread.join()

    def test_invalid_or_incompatible_configuration_stays_unchanged(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            out = root / "release"
            descriptor = build(out)["installers"][1]
            xdg = root / "config"
            config = xdg / "xiaoo" / "config.toml"
            config.parent.mkdir(parents=True)
            initial = '[hooker]\nplugins = "unsupported"\n'
            config.write_text(initial)
            insight = root / "insight"
            env = {"PATH": os.environ["PATH"], "XDG_CONFIG_HOME": str(xdg), "AGENT_INSIGHT_HOME": str(insight),
                   "AGENT_INSIGHT_OTLP_TRACES_URL": "https://example.test" + ROUTE, "AGENT_INSIGHT_CAPTURE_TOKEN": TOKEN}
            failed = subprocess.run(["bash", str(out / descriptor["path"])], capture_output=True, env=env)
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn(b"hooker.plugins", failed.stderr)
            self.assertEqual(config.read_text(), initial)
            self.assertFalse((insight / "xiaoo-trace-collector" / "connection.json").exists())
