import io
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[5]
BUILDER = ROOT / "deploy/collectors/build-qwenpaw.mjs"
ROUTE = "/v1/projects/default/observation/otlp/v1/traces"
TOKEN = "qwenpaw-install-fixture"

HOOK_FIXTURE = '''
import asyncio
import importlib.util
import sys
from types import ModuleType, SimpleNamespace

qwenpaw = ModuleType("qwenpaw")
qwenpaw.__path__ = []
sys.modules["qwenpaw"] = qwenpaw
sys.modules["qwenpaw.runtime"] = ModuleType("qwenpaw.runtime")
hooks_module = ModuleType("qwenpaw.runtime.hooks")
hooks_module.HookBase = type("HookBase", (), {})
hooks_module.HookResult = type("HookResult", (), {})
sys.modules["qwenpaw.runtime.hooks"] = hooks_module
phases = ModuleType("qwenpaw.runtime.phases")
phases.Phase = SimpleNamespace(PRE_EXECUTE="before", FINALLY="finally")
sys.modules["qwenpaw.runtime.phases"] = phases
legacy_package = ModuleType("qwenpaw_insight")
legacy_package.__path__ = []
sys.modules["qwenpaw_insight"] = legacy_package
entry = importlib.util.spec_from_file_location("qwenpaw_fixture_plugin", sys.argv[1])
backend = importlib.util.module_from_spec(entry)
entry.loader.exec_module(backend)
assert sys.modules["qwenpaw_insight"] is legacy_package
registered = []
api = SimpleNamespace(config={},
    register_startup_hook=lambda name, callback, priority: callback(),
    register_runtime_hook=registered.append,
    register_middleware=lambda *args, **kwargs: None,
    register_shutdown_hook=lambda *args, **kwargs: None,
    register_uninstall_hook=lambda *args, **kwargs: None)
backend.plugin.register(api)
assert [hook.phase for hook in registered] == ["before", "finally"]
ctx = SimpleNamespace(
    session_id="fixture-session", root_session_id="fixture-session", agent_id="fixture-agent",
    request=SimpleNamespace(channel="console", user_id="fixture", request_context={}),
    input_msgs=[{"role": "user", "content": "retain fixture prompt"}], error=None)

async def execute():
    await registered[0].run(ctx)
    collector = backend.get_collector()
    llm = collector.start_llm(session_id=ctx.session_id, model="fixture-model", input="retain fixture prompt")
    collector.finish_llm(llm, "The order shipped", {"input_tokens": 12, "output_tokens": 4})
    tool = collector.start_tool(session_id=ctx.session_id, tool_name="lookup_order", tool_input={"order": "A42"})
    collector.finish_tool(tool, status="failed", error="Fixture timeout")
    await registered[1].run(ctx)
    ctx.input_msgs = [{"role": "user", "content": "Confirm it"}]
    await registered[0].run(ctx)
    llm = collector.start_llm(session_id=ctx.session_id, model="fixture-model", input="Confirm it")
    collector.finish_llm(llm, "Confirmed.", {"input_tokens": 2, "output_tokens": 1})
    await registered[1].run(ctx)

asyncio.run(execute())
backend.get_collector().close()
'''


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.server.requests.append((self.path, dict(self.headers), json.loads(body)))
        if self.path.startswith("/redirect/"):
            self.send_response(302)
            self.send_header("Location", "/credential-target")
        else:
            self.send_response(200)
        self.end_headers()

    def do_GET(self):
        self.server.requests.append((self.path, dict(self.headers), None))
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_args):
        pass


def build(output):
    subprocess.run(["node", str(BUILDER), str(output)], check=True, capture_output=True, text=True)
    return json.loads((output / "manifest.json").read_text())


class InstallerTest(unittest.TestCase):
    def test_installs_packaged_plugin_preserves_preferences_and_runs_bearer_hooks(self):
        with TemporaryDirectory(prefix="qwenpaw-install-") as scratch:
            root = Path(scratch)
            release = root / "release"
            release.mkdir()
            metadata = release / "manifest.json"
            other_asset = {"key": "existing", "path": "other.zip"}
            metadata.write_text(json.dumps({"version": 1, "installers": [], "assets": [other_asset]}))
            manifest = build(release)
            self.assertEqual(build(release), manifest)
            self.assertIn(other_asset, manifest["assets"])
            self.assertEqual([row["platform"] for row in manifest["installers"]], ["linux", "macos"])
            self.assertTrue(all(row["variant"] == "standard" and row["frameworks"] == ["qwenpaw"] for row in manifest["installers"]))
            asset = next(row for row in manifest["assets"] if row["key"] == "qwenpaw-collector")
            with ZipFile(io.BytesIO((release / asset["path"]).read_bytes())) as archive:
                self.assertIn("pyproject.toml", archive.namelist())
                self.assertIn("qwenpaw_insight/_plugin_assets/backend.py", archive.namelist())
                self.assertFalse(any(name.endswith("config.json") for name in archive.namelist()))

            working = root / "QwenPaw work"
            plugin = working / "plugins" / "agent-insight-qwenpaw"
            plugin.mkdir(parents=True)
            spool = root / "previous spool"
            spool.mkdir()
            old_state = spool / "old-account" / "pending.json"
            old_state.parent.mkdir()
            old_state.write_text('{"resourceSpans":[]}')
            config_file = plugin / "config.json"
            config_file.write_text(json.dumps({
                "endpoint": "https://prior.example/v1/traces", "api_key": "prior-key", "spool_dir": str(spool),
                "log_file": str(root / "collector.log"), "max_content_chars": 99, "vendor_option": {"preserve": True},
            }))
            config_file.chmod(0o644)
            unrelated = plugin / "custom-notes.txt"
            unrelated.write_text("preserve me")
            with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
                server.requests = []
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    origin = f"http://127.0.0.1:{server.server_port}"
                    endpoint = origin + ROUTE
                    env = {"PATH": os.environ["PATH"], "AGENT_INSIGHT_QWENPAW_PYTHON": sys.executable,
                           "QWENPAW_WORKING_DIR": str(working), "AGENT_INSIGHT_HOME": str(root / "insight"),
                           "AGENT_INSIGHT_OTLP_TRACES_URL": endpoint, "AGENT_INSIGHT_CAPTURE_TOKEN": TOKEN}
                    artifact = release / manifest["installers"][0]["path"]
                    for _ in range(2):
                        installed = subprocess.run(["bash", str(artifact)], env=env, capture_output=True, text=True)
                        self.assertEqual(installed.returncode, 0, installed.stderr)
                        self.assertNotIn(TOKEN, installed.stdout + installed.stderr)
                    self.assertEqual(config_file.stat().st_mode & 0o777, 0o600)
                    configured = json.loads(config_file.read_text())
                    self.assertEqual(configured["endpoint"], endpoint)
                    self.assertEqual(configured["api_key"], TOKEN)
                    self.assertEqual(configured["max_content_chars"], 99)
                    self.assertEqual(configured["vendor_option"], {"preserve": True})
                    self.assertEqual(configured["spool_dir"], str(spool))
                    self.assertEqual(unrelated.read_text(), "preserve me")
                    self.assertEqual(old_state.read_text(), '{"resourceSpans":[]}')
                    self.assertEqual(json.loads((plugin / "plugin.json").read_text())["type"], "hook")
                    runtime_env = {"PATH": os.environ["PATH"], "AGENT_INSIGHT_OTLP_TRACES_URL": origin + "/redirect/v1/traces"}
                    command = [sys.executable, "-I", "-B", "-c", HOOK_FIXTURE, str(plugin / "backend.py")]
                    subprocess.run(command, env=runtime_env, check=True, capture_output=True)
                    self.assertTrue(server.requests)
                    self.assertTrue(all(path == ROUTE and headers.get("Authorization") == ("Bearer " + TOKEN)
                                        and "X-Witty-Api-Key" not in headers for path, headers, _ in server.requests))
                    payloads = [payload for _, _, payload in server.requests]
                    spans = {
                        span["spanId"]: span
                        for payload in payloads
                        for resource in payload["resourceSpans"]
                        for scope in resource["scopeSpans"] for span in scope["spans"]
                    }
                    model = next(span for span in spans.values() if span["name"] == "llm.fixture-model")
                    tool = next(span for span in spans.values() if span["name"] == "tool.lookup_order")
                    root = spans[model["parentSpanId"]]
                    self.assertEqual(tool["parentSpanId"], root["spanId"])
                    self.assertEqual(root["traceId"], model["traceId"])
                    self.assertEqual(root["traceId"], tool["traceId"])
                    self.assertIn({"key": "llm.token_count.prompt", "value": {"intValue": "12"}}, model["attributes"])
                    self.assertIn({"key": "output.value", "value": {"stringValue": "The order shipped"}}, model["attributes"])
                    self.assertEqual(tool["status"]["code"], 2)
                    if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
                        Path(fixture).write_text(json.dumps(payloads))
                    archived = list(spool.rglob("*.json.sent"))
                    self.assertTrue(archived)
                    self.assertTrue(all(file.stat().st_mode & 0o777 == 0o600 for file in archived))

                    after_first = len(server.requests)
                    subprocess.run(command, env=dict(runtime_env, AGENT_INSIGHT_CAPTURE_TOKEN=TOKEN + "-redirect"),
                                   check=True, capture_output=True)
                    redirects = server.requests[after_first:]
                    self.assertTrue(redirects)
                    self.assertTrue(all(path == "/redirect/v1/traces" for path, _, _ in redirects))

                    previous = len(server.requests)
                    vendor_env = {"PATH": os.environ["PATH"], "AGENT_INSIGHT_API_KEY": "ambient-fixture-key",
                                  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": origin + "/redirect/v1/traces"}
                    subprocess.run(command, env=vendor_env, check=True, capture_output=True)
                    self.assertTrue(server.requests[previous:])
                    self.assertTrue(all(path == ROUTE and headers.get("Authorization") == ("Bearer " + TOKEN)
                                        for path, headers, _ in server.requests[previous:]))
                finally:
                    server.shutdown()
                    thread.join()

    def test_installer_rejects_invalid_destination_without_touching_existing_config(self):
        with TemporaryDirectory(prefix="qwenpaw-invalid-install-") as scratch:
            root = Path(scratch)
            release = root / "release"
            manifest = build(release)
            working = root / "work"
            plugin = working / "plugins" / "agent-insight-qwenpaw"
            plugin.mkdir(parents=True)
            config = plugin / "config.json"
            old = b'{"api_key":"old","endpoint":"https://old.example/v1/traces"}\n'
            config.write_bytes(old)
            env = {"PATH": os.environ["PATH"], "AGENT_INSIGHT_QWENPAW_PYTHON": sys.executable,
                   "QWENPAW_WORKING_DIR": str(working), "AGENT_INSIGHT_HOME": str(root / "insight"),
                   "AGENT_INSIGHT_OTLP_TRACES_URL": "http://remote.example/v1/logs", "AGENT_INSIGHT_CAPTURE_TOKEN": TOKEN}
            failed = subprocess.run(["bash", str(release / manifest["installers"][0]["path"])], env=env, capture_output=True)
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn(b"project OTLP Trace endpoint", failed.stderr)
            self.assertEqual(config.read_bytes(), old)
            self.assertFalse((plugin / "backend.py").exists())

    def test_default_project_does_not_require_a_project_variable(self):
        with TemporaryDirectory(prefix="qwenpaw-default-project-") as scratch:
            root = Path(scratch)
            release = root / "release"
            manifest = build(release)
            working = root / "work"
            env = {"PATH": os.environ["PATH"], "AGENT_INSIGHT_QWENPAW_PYTHON": sys.executable,
                   "QWENPAW_WORKING_DIR": str(working), "AGENT_INSIGHT_HOME": str(root / "insight"),
                   "AGENT_INSIGHT_PLATFORM_URL": "http://192.0.2.40:3000/", "AGENT_INSIGHT_CAPTURE_TOKEN": TOKEN}
            complete = subprocess.run(["bash", str(release / manifest["installers"][0]["path"])], env=env, capture_output=True)
            self.assertEqual(complete.returncode, 0, complete.stderr)
            config = json.loads((working / "plugins" / "agent-insight-qwenpaw" / "config.json").read_text())
            self.assertEqual(config["endpoint"], "http://192.0.2.40:3000" + ROUTE)
            self.assertTrue(Path(config["spool_dir"]).is_relative_to(root))
