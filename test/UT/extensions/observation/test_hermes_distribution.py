import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[4]
PROJECT_TRACES = "/v1/projects/hermes-preview/observation/otlp/v1/traces"
DEFAULT_TRACES = "/v1/projects/default/observation/otlp/v1/traces"


class HermesDistributionTest(unittest.TestCase):
    def test_installed_hooks_send_bearer_from_the_scoped_pair(self):
        received = []

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                if self.path.rstrip("/") == "/api/ingest/otel/v1/traces":
                    self.send_response(410)
                    self.end_headers()
                    return
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                received.append((self.path, self.headers.get("Authorization"), self.headers.get("x-witty-api-key"), body))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        with tempfile.TemporaryDirectory() as temporary, ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as receiver:
            thread = threading.Thread(target=receiver.serve_forever)
            thread.start()
            try:
                root = Path(temporary)
                home, insight, hermes = (root / name for name in ("home", "insight", "hermes"))
                executables, distribution = root / "bin", root / "distribution"
                for item in (home, insight, hermes, executables, distribution):
                    item.mkdir()
                legacy = insight / ".env"
                legacy.write_text("AGENT_INSIGHT_API_KEY=old-key\nAGENT_INSIGHT_HOST=https://legacy.example\n")
                tool = executables / "hermes"
                tool.write_text('#!/usr/bin/env sh\nprintf "%s\\n" "$@" > "$HERMES_HOME/enable.log"\n')
                tool.chmod(0o700)
                manifest = distribution / "manifest.json"
                previous = {"key": "other-asset", "path": "readme.txt"}
                manifest.write_text(json.dumps({"version": 1, "installers": [], "assets": [previous]}))
                subprocess.run(["node", ROOT / "deploy/collectors/build-hermes.mjs", distribution], check=True)
                catalog = json.loads(manifest.read_text())
                self.assertIn(previous, catalog["assets"])
                self.assertIn({"key": "hermes-plugin", "path": "hermes-plugin.py"}, catalog["assets"])
                self.assertEqual([(item["platform"], item["frameworks"]) for item in catalog["installers"]],
                                 [("linux", ["hermes"]), ("macos", ["hermes"])])
                origin = f"http://127.0.0.1:{receiver.server_port}"
                environment = {**os.environ, "HOME": str(home), "HERMES_HOME": str(hermes), "AGENT_INSIGHT_HOME": str(insight),
                               "PATH": str(executables) + os.pathsep + os.environ["PATH"],
                               "AGENT_INSIGHT_PLATFORM_URL": origin, "AGENT_INSIGHT_OTLP_TRACES_URL": origin + PROJECT_TRACES,
                               "AGENT_INSIGHT_CAPTURE_TOKEN": "new-key", "AGENT_INSIGHT_API_KEY": "legacy-process-key"}
                environment.pop("AGENT_INSIGHT_DATA_DIR", None)
                installed = hermes / "plugins/agent_insight_hermes"
                installed.mkdir(parents=True)
                (installed / "__init__.py").write_text("raise RuntimeError('legacy Hermes plugin was still loaded')\n")
                (installed / "plugin.yaml").write_text("name: agent_insight_hermes\nversion: 0.2.0\n")
                old_queue = insight / "data/hermes-otel-spool"
                old_queue.mkdir(parents=True)
                (old_queue / "unsent.json").write_text('{"legacy": true}')
                old_config = json.dumps({"host": origin, "api_key": "previous-plugin-key", "spool_dir": str(old_queue)})
                (installed / "config.json").write_text(old_config)
                for _ in range(2):
                    subprocess.run(["bash", distribution / catalog["installers"][0]["path"]],
                                   env=environment, check=True, capture_output=True)
                self.assertEqual(list(installed.parent.iterdir()), [installed])
                self.assertEqual((installed / "config.json").read_text(), old_config)
                self.assertEqual((old_queue / "unsent.json").read_text(), '{"legacy": true}')
                self.assertEqual((installed / "capture.json").stat().st_mode & 0o777, 0o600)
                self.assertIn("pre_llm_call", (installed / "plugin.yaml").read_text())
                self.assertEqual((hermes / "enable.log").read_text().splitlines(),
                                 ["plugins", "enable", "agent_insight_hermes", "--no-allow-tool-override"])
                app = """
import json
import os
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import agent_insight_hermes as plugin
class Context:
    def __init__(self): self.hooks = {}
    def register_hook(self, name, callback): self.hooks[name] = callback
ctx = Context()
plugin.register(ctx)
assert len(ctx.hooks) == 10
ctx.hooks['pre_llm_call'](session_id='test-session', turn_id='test-turn', model='fixture', user_message='Read the order')
ctx.hooks['post_llm_call'](session_id='test-session', turn_id='test-turn', assistant_response='Shipped.')
ctx.hooks['pre_llm_call'](session_id='test-session', turn_id='second', model='fixture', user_message='Confirm it')
ctx.hooks['post_llm_call'](session_id='test-session', turn_id='second', assistant_response='Confirmed.')
ctx.hooks['on_session_end'](session_id='test-session')
first = plugin._load_config()
capture_file = Path(plugin.__file__).with_name('capture.json')
configured = json.loads(capture_file.read_text())
capture_file.write_text(json.dumps({**configured, 'api_key': 'changed-key'}))
rotated = plugin._load_config()
assert first['spool_dir'] != rotated['spool_dir']
capture_file.write_text('{')
broken = plugin._load_config()
assert not broken['endpoint'] and not broken['api_key']
assert first['spool_dir'] != broken['spool_dir']
capture_file.unlink()
legacy = plugin._load_config()
assert not legacy['endpoint'] and not legacy['api_key']
os.environ.pop('AGENT_INSIGHT_OTLP_ENDPOINT')
legacy_route = '/api/ingest/otel/v1/traces/'
cases = [
    ('AGENT_INSIGHT_HOST', ''),
    ('AGENT_INSIGHT_HOST', legacy_route),
    ('AGENT_INSIGHT_OTLP_ENDPOINT', ''),
    ('AGENT_INSIGHT_OTLP_ENDPOINT', legacy_route),
    ('AGENT_INSIGHT_OTLP_ENDPOINT', '/custom/v1/traces'),
]
for variable, route in cases:
    os.environ[variable] = sys.argv[2] + route
    fallback = plugin._load_config()
    fallback['spool_dir'] = str(capture_file.parent / 'fallback-spool')
    exporter = plugin._DeltaExporter(fallback)
    try:
        assert exporter._send(b'{"resourceSpans":[]}')[0]
    finally:
        exporter.close()
"""
                overrides = {**environment, "AGENT_INSIGHT_OTLP_ENDPOINT": origin + PROJECT_TRACES + '/'}
                overrides.pop("AGENT_INSIGHT_CAPTURE_TOKEN")
                subprocess.run([sys.executable, "-B", "-c", app, installed.parent, origin], env=overrides, check=True)
                self.assertGreater(len(received), 5)
                self.assertTrue(all(item[0:3] == (PROJECT_TRACES, "Bearer new-key", None) for item in received[:-5]))
                spans = {
                    span["spanId"]: span
                    for _, _, _, payload in received[:-5]
                    for resource in payload["resourceSpans"]
                    for scope in resource["scopeSpans"] for span in scope["spans"]
                }
                model = next(span for span in spans.values() if span["name"] == "llm.fixture")
                parent = spans[model["parentSpanId"]]
                self.assertEqual(model["traceId"], parent["traceId"])
                self.assertIn({"key": "agent.insight.framework", "value": {"stringValue": "hermes"}}, model["attributes"])
                self.assertIn({"key": "input.value", "value": {"stringValue": "Read the order"}}, model["attributes"])
                self.assertIn({"key": "output.value", "value": {"stringValue": "Shipped."}}, model["attributes"])
                self.assertEqual([item[:3] for item in received[-5:]], [
                    *((DEFAULT_TRACES, "Bearer legacy-process-key", None),) * 4,
                    ("/custom/v1/traces", None, "legacy-process-key"),
                ])
                self.assertEqual(legacy.read_text(), "AGENT_INSIGHT_API_KEY=old-key\nAGENT_INSIGHT_HOST=https://legacy.example\n")
                self.assertEqual((old_queue / "unsent.json").read_text(), '{"legacy": true}')
                if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
                    Path(fixture).write_text(json.dumps([payload for _, _, _, payload in received[:-5]]))
            finally:
                receiver.shutdown()
                thread.join()
