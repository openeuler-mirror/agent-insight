import hashlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from agent_insight_llamaindex.config import CollectorConfig
from agent_insight_llamaindex.model import SpanRecord
from agent_insight_llamaindex.otlp import encode_batch
from agent_insight_llamaindex.uploader import CollectorRuntime


ROOT = Path(__file__).resolve().parents[4]
PROJECT_TRACE = "/v1/projects/another-project/observation/otlp/v1/traces"
DEFAULT_TRACE = "/v1/projects/default/observation/otlp/v1/traces"
LEGACY_TRACE = "/api/ingest/otel/v1/traces"


class LlamaIndexDistributionTest(unittest.TestCase):
    def test_distribution_preserves_existing_assets_and_configures_without_provider_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            distribution = root / "distribution"
            distribution.mkdir()
            manifest = distribution / "manifest.json"
            previous = {"version": 1, "installers": [], "assets": [{"key": "opencode", "path": "opencode.js"}]}
            manifest.write_text(json.dumps(previous), encoding="utf-8")
            command = ["node", str(ROOT / "deploy/collectors/build-llamaindex.mjs"), str(distribution)]
            subprocess.run(command, capture_output=True, check=True)
            subprocess.run(command, capture_output=True, check=True)
            self.assertEqual(json.loads(manifest.read_text(encoding="utf-8")), {**previous, "assets": [
                *previous["assets"], {"key": "llamaindex-collector", "path": "agent-insight-llamaindex.zip"},
            ]})
            installed = root / "installed"
            with zipfile.ZipFile(distribution / "agent-insight-llamaindex.zip") as archive:
                self.assertIn("agent_insight_llamaindex/_bootstrap/sitecustomize.py", archive.namelist())
                self.assertTrue(all(name.startswith("agent_insight_llamaindex/") and name.endswith(".py") for name in archive.namelist()))
                archive.extractall(installed)
            insight = root / "insight"
            config = insight / "llamaindex.json"
            environment = {
                **os.environ,
                "PYTHONPATH": str(installed),
                "AGENT_INSIGHT_HOME": str(insight),
                "AGENT_INSIGHT_LLAMA_CONFIG": str(config),
                "AGENT_INSIGHT_LLAMA_SPOOL_DIR": str(insight / "spool"),
                "AGENT_INSIGHT_API_KEY": "test-credential",
            }
            environment.pop("AGENT_INSIGHT_DATA_DIR", None)
            endpoint = "https://example.test" + PROJECT_TRACE
            subprocess.run([sys.executable, "-S", "-m", "agent_insight_llamaindex.cli", "configure", "--endpoint", endpoint],
                           env=environment, capture_output=True, check=True, cwd=root)
            self.assertEqual(json.loads(config.read_text(encoding="utf-8"))["endpoint"], endpoint)
            if os.name == "posix":
                self.assertEqual(config.stat().st_mode & 0o777, 0o600)

    def test_exports_model_and_tool_spans_with_migrated_and_explicit_otlp_routes(self):
        requests = []

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                if self.path.rstrip("/") == LEGACY_TRACE:
                    self.send_response(410)
                    self.end_headers()
                    return
                body = self.rfile.read(int(self.headers["Content-Length"]))
                requests.append((self.path, self.headers.get("Authorization"), self.headers.get("x-witty-api-key"), body))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        with tempfile.TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                root = Path(directory)
                origin = f"http://127.0.0.1:{server.server_port}"
                batch = root / "fixture.json"
                trace_id = "a" * 32
                agent_id = "1" * 16
                config = CollectorConfig(service_name="llamaindex-fixture", spool_dir=root / "spool")
                records = [
                    SpanRecord(trace_id, agent_id, None, "order", "Order agent", "agent", 100, 116),
                    SpanRecord(trace_id, "2" * 16, agent_id, "order", "Chat", "llm", 101, 108, attributes={
                        "gen_ai.request.model": "fixture-model", "gen_ai.usage.input_tokens": 12,
                    }),
                    SpanRecord(trace_id, "3" * 16, agent_id, "order", "Lookup", "tool", 108, 115,
                               status="error", status_message="timeout", attributes={"gen_ai.tool.name": "lookup"}),
                ]
                body = json.dumps(encode_batch(records, config)).encode()
                batch.write_bytes(body)
                for endpoint in (origin + PROJECT_TRACE, origin, origin + LEGACY_TRACE + "/", origin + "/custom/v1/traces"):
                    runtime = CollectorRuntime(CollectorConfig(endpoint=endpoint, api_key="test-credential", spool_dir=root / "spool"))
                    self.assertEqual(runtime._upload(batch), (True, False, None))
                self.assertEqual(requests, [
                    (PROJECT_TRACE, "Bearer test-credential", None, body),
                    (DEFAULT_TRACE, "Bearer test-credential", None, body),
                    (DEFAULT_TRACE, "Bearer test-credential", None, body),
                    ("/custom/v1/traces", None, "test-credential", body),
                ])
                exported = json.loads(requests[0][3])["resourceSpans"][0]["scopeSpans"][0]["spans"]
                agent, model, tool = exported
                self.assertEqual([span["traceId"] for span in exported], [trace_id] * 3)
                self.assertNotIn("parentSpanId", agent)
                self.assertEqual(model["parentSpanId"], agent["spanId"])
                self.assertEqual(tool["parentSpanId"], agent["spanId"])
                self.assertIn({"key": "gen_ai.usage.input_tokens", "value": {"intValue": "12"}}, model["attributes"])
                self.assertEqual(tool["status"], {"code": 2, "message": "timeout"})
                if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
                    Path(fixture).write_text(json.dumps([json.loads(requests[0][3])]))
            finally:
                server.shutdown()
                thread.join()

    def test_legacy_environment_keeps_only_the_same_account_pending_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            origin = "https://example.test"
            key = "fixture-key"
            legacy_hash = hashlib.sha256(f"{origin + LEGACY_TRACE}\0{key}".encode()).hexdigest()[:16]
            pending = root / "otel_data" / "llamaindex" / f"account-{legacy_hash}" / "spool"
            pending.mkdir(parents=True)
            with patch.dict(os.environ, {
                "AGENT_INSIGHT_HOME": directory, "AGENT_INSIGHT_HOST": origin, "AGENT_INSIGHT_API_KEY": key,
            }, clear=True):
                config = CollectorConfig.load()
                self.assertEqual(config.endpoint, origin + DEFAULT_TRACE)
                self.assertEqual(config.spool_dir, pending.resolve())
                self.assertNotEqual(CollectorConfig.load(api_key="rotated").spool_dir, pending.resolve())
                self.assertNotEqual(CollectorConfig.load(endpoint="https://elsewhere.test").spool_dir, pending.resolve())

    def test_project_trace_redirect_does_not_forward_credentials_or_acknowledge_batch(self):
        redirects = []

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(302)
                self.send_header("Location", "/redirected")
                self.end_headers()

            def do_GET(self):
                redirects.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        with tempfile.TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                root = Path(directory)
                endpoint = f"http://127.0.0.1:{server.server_port}{PROJECT_TRACE}"
                batch = root / "fixture.json"
                batch.write_bytes(b'{"resourceSpans":[]}')
                runtime = CollectorRuntime(CollectorConfig(endpoint=endpoint, api_key="test-credential", spool_dir=root / "spool"))
                self.assertEqual(runtime._upload(batch), (False, False, "HTTP 302"))
                self.assertEqual(redirects, [])
            finally:
                server.shutdown()
                thread.join()
