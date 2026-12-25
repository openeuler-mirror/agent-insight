import asyncio
import hashlib
import hmac
import importlib.util
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace as Obj
from unittest.mock import Mock, patch

REPO = pathlib.Path(__file__).resolve().parents[4]
BEARER = "fixture_jw_reporting_key"
TRACE_URL = "http://127.0.0.1:4311/v1/projects/default/observation/otlp/v1/traces"


class JiuwenDistributionTest(unittest.TestCase):
    def test_installer_updates_only_jiuwen_discovery_and_pairs_capture_settings(self):
        with tempfile.TemporaryDirectory(prefix="jiuwen-install-test-") as directory:
            root = pathlib.Path(directory)
            home = root / "swarm home"
            dot_env = home / "config" / ".env"
            dot_env.parent.mkdir(parents=True)
            shared_env = root / "shared-config"
            shared_env.write_text('# settings\nCUSTOM_KEY="do not change"\nEXTENSION_DIRS="builtin;user extensions" # keep two\n'
                                  'OTEL_ENABLED=false\nAGENT_INSIGHT_API_KEY=legacy-key\n')
            shared_env.chmod(0o640)
            dot_env.symlink_to(shared_env)
            output = root / "distribution"
            env = {**os.environ, "JIUWENSWARM_DATA_DIR": str(home), "AGENT_INSIGHT_OTLP_TRACES_URL": TRACE_URL,
                   "AGENT_INSIGHT_CAPTURE_TOKEN": BEARER, "AGENT_INSIGHT_PLATFORM_URL": "http://127.0.0.1:4311"}
            build = ["node", str(REPO / "deploy/collectors/build-jiuwen.mjs"), str(output)]
            subprocess.run(build, check=True)
            subprocess.run(build, check=True)
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertEqual({(row["variant"], row["platform"], *row["frameworks"]) for row in manifest["installers"]},
                             {("standard", platform, "jiuwen") for platform in ("linux", "macos", "windows")})
            subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], env=env, check=True, capture_output=True)
            installed = dot_env.read_text()
            active = home / "application_plugins" / "agent-insight-observability"
            self.assertFalse(active.exists())
            active.mkdir(parents=True)
            (active / "extension.py").write_text("# stale")
            (active / "capture.json").write_text("{}")
            self.assertTrue(dot_env.is_symlink())
            self.assertEqual(stat.S_IMODE(shared_env.stat().st_mode), 0o640)
            self.assertIn('CUSTOM_KEY="do not change"', installed)
            self.assertIn("AGENT_INSIGHT_API_KEY=legacy-key", installed)
            self.assertNotIn(BEARER, installed)
            self.assertIn("OTEL_ENABLED=true", installed)
            self.assertIn("builtin;user extensions;" + str(home / "extensions"), installed)
            subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], env=env, check=True, capture_output=True)
            self.assertEqual(installed, dot_env.read_text())
            extension = home / "extensions" / "agent-insight-observability"
            for name in ("extension.py", "extension.yaml", "capture.json"):
                self.assertEqual((active / name).read_bytes(), (extension / name).read_bytes())
            self.assertEqual(stat.S_IMODE((active / "capture.json").stat().st_mode), 0o600)
            config = extension / "capture.json"
            self.assertEqual(stat.S_IMODE(config.stat().st_mode), 0o600)
            self.assertEqual(json.loads(config.read_text()), {"endpoint": TRACE_URL, "token": BEARER})
            self.assertIn("id: agent-insight-observability", (extension / "extension.yaml").read_text())
            run = subprocess.run([sys.executable, "-c", r'''
import asyncio
import importlib.util
import json
import os
import sys
import types

observed = {}
provider = types.ModuleType("openjiuwen.agent_teams.observability")
provider.ObservabilityConfig = lambda **kwargs: kwargs
provider.is_initialized = lambda: False
def capture(config):
    observed.update(config)
    observed["headers"] = os.environ.get("OTEL_EXPORTER_OTLP_TRACES_HEADERS")
provider.init_observability = capture
provider.shutdown_observability = lambda: None
sys.modules[provider.__name__] = provider
spec = importlib.util.spec_from_file_location("installed_jiuwen_extension", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
asyncio.run(module.register_extensions(None))
assert os.environ["OTEL_EXPORTER_OTLP_TRACES_HEADERS"] == "Authorization=previous-system-header"

# Exercise the installed collector without a running SDK or OTLP endpoint.
from types import SimpleNamespace as Obj
from unittest.mock import patch
sdk = types.ModuleType("opentelemetry.sdk.trace")
sdk.ReadableSpan = Obj
api = types.ModuleType("opentelemetry.trace")
api.SpanContext = lambda trace_id, span_id, *rest: Obj(trace_id=trace_id, span_id=span_id, trace_flags=1, trace_state=None)
def span(run, idx, start, end, session=None, parent=None):
    attrs = {"openjiuwen.trace.root": True, "gen_ai.conversation.id": session,
             "gen_ai.operation.name": "invoke_agent", "openjiuwen.trajectory.record.kind": "turn",
             "openjiuwen.execution.subject.kind": "main_agent", "openjiuwen.span.input": str(start),
             "openjiuwen.span.output": str(end), "gen_ai.usage.input_tokens": 27} if session else {}
    return Obj(context=api.SpanContext(run, idx), attributes=attrs, name="native", parent=parent, kind=1,
               start_time=start*1_000_000, end_time=end*1_000_000, events=(), links=(), status=0,
               resource=None, instrumentation_scope=None)

with patch.dict(sys.modules, {sdk.__name__: sdk, api.__name__: api}):
    traces = module._SessionTraces("test")
    a, b = span(10, 1, 0, 3000, "s"), span(20, 2, 63000, 65000, "s")
    call = span(10, 3, 100, 200, parent=a.context)
    traces.start(a)
    [child] = traces.project([call])
    [first] = traces.project([a])
    assert first.context.trace_id == child.context.trace_id != a.context.trace_id
    assert child.parent == first.context and first.parent is None
    assert "agent_insight.session_turn" not in a.attributes
    assert first.attributes["agent_insight.session_turn"] is True
    fresh = module._SessionTraces("test")
    fresh.start(b)
    [second, child2] = fresh.project([b, span(20, 8, 63000, 64000, parent=b.context)])
    assert first.context.trace_id == second.context.trace_id and first.context.span_id != second.context.span_id
    assert second.attributes["agent_insight.original_trace_id"] == f"{20:032x}"
    assert "agent_insight.active_duration_ms" not in second.attributes
    def encode(item):
        fields = dict(item.attributes, **{"agent_insight.framework": "jiuwen"})
        if item.parent:
            fields.update({"gen_ai.operation.name": "chat", "gen_ai.request.model": "fixture"})
        return dict(traceId=f"{item.context.trace_id:032x}", spanId=f"{item.context.span_id:016x}",
                    **({"parentSpanId": f"{item.parent.span_id:016x}"} if item.parent else {}),
                    name=item.name, startTimeUnixNano=str(1700000000000000000 + item.start_time),
                    endTimeUnixNano=str(1700000000000000000 + item.end_time),
                    attributes=[dict(key=k, value={"boolValue": v} if isinstance(v, bool) else {"stringValue": str(v)})
                                for k,v in fields.items()])
    if os.getenv("COLLECTOR_TEST_OTLP_OUTPUT"):
        packets = [dict(resourceSpans=[dict(scopeSpans=[dict(spans=list(map(encode, rows)))])])
                   for rows in ([second,child2],[child],[first],[second,child2])]
        with open(os.environ["COLLECTOR_TEST_OTLP_OUTPUT"],"w") as out:
            json.dump(packets,out)
    transport = span(30, 10, 0, 1000)
    wrapped = span(30, 11, 10, 950, "s", transport.context)
    nested = span(30, 12, 20, 850, parent=wrapped.context)
    model = span(30, 13, 30, 800, parent=nested.context)
    sibling = span(30, 14, 960, 990, parent=transport.context)
    independent = span(30, 15, 1000, 1200, "other", transport.context)
    for item in (transport, wrapped, nested, model, sibling, independent):
        traces.start(item)
    [projected_model] = traces.project([model])
    parent, parallel, turn, step, separate = traces.project([transport, sibling, wrapped, nested, independent])
    assert parent is transport and parallel is sibling
    assert turn.parent is None and turn.attributes["agent_insight.session_turn"] is True
    assert wrapped.parent == transport.context
    assert turn.context.trace_id == first.context.trace_id == projected_model.context.trace_id
    assert projected_model.parent == step.context and step.parent == turn.context
    assert separate.parent is None and separate.context.trace_id != turn.context.trace_id
    other = span(30, 4, 0, 1, "other")
    fresh.start(other)
    assert fresh.project([other])[0].context.trace_id != first.context.trace_id
    team = span(40, 5, 0, 1, "s")
    team.attributes["openjiuwen.execution.subject.kind"] = "team_leader"
    native = [team, span(50, 6, 0, 1, "process_cli_123"), span(60, 7, 0, 1)]
    for item in native: fresh.start(item)
    assert fresh.project(native) == native

print(json.dumps(observed))
''', str(extension / "extension.py")], text=True, check=True, capture_output=True, env={
                **os.environ, "OTEL_ENABLED": "true", "AGENT_INSIGHT_OTLP_ENDPOINT": "http://old.invalid/",
                "AGENT_INSIGHT_API_KEY": "old-key", "OTEL_EXPORTER_OTLP_TRACES_HEADERS": "Authorization=previous-system-header",
            })
            observed = json.loads(run.stdout.splitlines()[-1])
            self.assertEqual(observed["endpoint"], TRACE_URL)
            self.assertEqual(observed["service_name"], "jiuwenswarm")
            self.assertEqual(observed["exporter"], "otlp_http")
            self.assertEqual(observed["headers"], "Authorization=Bearer%20" + BEARER)

    def test_reinstall_switches_new_sessions_in_both_running_collectors(self):
        with tempfile.TemporaryDirectory(prefix="jiuwen-hot-reload-") as directory:
            root = pathlib.Path(directory)
            output = root / "distribution"
            subprocess.run(["node", str(REPO / "deploy/collectors/build-jiuwen.mjs"), str(output)], check=True)
            personal, enterprise = [root / parent / "agent-insight-observability"
                                    for parent in ("extensions", "application_plugins")]
            enterprise.mkdir(parents=True)
            (enterprise / "extension.py").write_text("# previous installation")

            def install(url, key, **options):
                subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], check=True, capture_output=True, env={
                    **os.environ, "JIUWENSWARM_DATA_DIR": directory, "AGENT_INSIGHT_OTLP_TRACES_URL": url,
                    "AGENT_INSIGHT_PLATFORM_URL": url.split("/v1/")[0], "AGENT_INSIGHT_CAPTURE_TOKEN": key, **options,
                })

            install(TRACE_URL, BEARER)
            for plugin in (personal, enterprise):
                with self.subTest(plugin=plugin.parent.name):
                    install(TRACE_URL, BEARER)
                    self._check_live_collector(plugin, install, shared=plugin == enterprise)

    def _check_live_collector(self, plugin, install, shared):
        sent, closed, options = [], [], {}

        class Client:
            def __init__(self, endpoint, headers):
                self.target = endpoint, headers["Authorization"]

            def export(self, spans):
                sent.append((self.target, [span.context.span_id for span in spans]))
                return "ok"

            def shutdown(self):
                closed.append(self.target)

        class Batch:
            def __init__(self, exporter):
                self.exporter = exporter
                self.pending = []

            def on_end(self, span):
                self.pending.append(span)

            def force_flush(self, timeout):
                result = self.exporter.export(self.pending)
                self.pending.clear()
                return result == "ok"

            def shutdown(self):
                self.exporter.shutdown()

        def attach(config, *, span_exporter_override, additional_span_processors):
            self.assertFalse(options)
            options.update(queue=span_exporter_override, tracker=additional_span_processors[0])

        def initialize(config, *, span_exporter_override, additional_span_processors):
            self.assertFalse(shared)
            attach(config, span_exporter_override=span_exporter_override,
                   additional_span_processors=additional_span_processors)

        def context(trace_id, span_id, *args):
            return Obj(trace_id=trace_id, span_id=span_id, trace_flags=1, trace_state=None)

        def start(idx, session=None, parent=None):
            # Different sessions can be wrapped by the same native HTTP trace.
            attrs = {"openjiuwen.trace.root": True, "gen_ai.conversation.id": session,
                     "openjiuwen.trajectory.record.kind": "turn", "openjiuwen.execution.subject.kind": "main_agent"}
            span = Obj(context=context(100, idx), attributes=attrs, name="run", parent=parent, kind=1,
                       start_time=0, end_time=1, events=(), links=(), status=0, resource=None, instrumentation_scope=None)
            options["tracker"].on_start(span)
            return span

        provider = Obj(ObservabilityConfig=lambda **kwargs: kwargs, is_initialized=lambda: shared,
                       init_observability=initialize, shutdown_observability=Mock())
        modules = {
            "openjiuwen.agent_teams.observability": provider,
            "openjiuwen.extensions.observability.setup": Obj(init_observability=attach),
            "openjiuwen.harness.observability": None,
            "opentelemetry.sdk.trace": Obj(SpanProcessor=object, ReadableSpan=Obj),
            "opentelemetry.trace": Obj(SpanContext=context),
            "opentelemetry.sdk.trace.export": Obj(BatchSpanProcessor=Batch, SpanExporter=object,
                                                 SpanExportResult=Obj(SUCCESS="ok", FAILURE="error")),
            "opentelemetry.exporter.otlp.proto.http.trace_exporter": Obj(OTLPSpanExporter=Client),
        }
        path = plugin / "extension.py"
        original = path.stat()
        spec = importlib.util.spec_from_file_location("installed_jiuwen", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        other = TRACE_URL.replace(":4311", ":4312")
        if shared:
            (plugin.parent.parent / "insight-harbor-rail").mkdir()
        with patch.dict(sys.modules, modules), patch.dict(os.environ, OTEL_ENABLED="true"):
            extension, = asyncio.run(module.register_extensions(None))
            extension.wire()
            sibling = "extensions" if shared else "application_plugins"
            copy_path = plugin.parent.parent / sibling / plugin.name / "extension.py"
            copy_spec = importlib.util.spec_from_file_location("second_jiuwen_copy", copy_path)
            copy_module = importlib.util.module_from_spec(copy_spec)
            copy_spec.loader.exec_module(copy_module)
            duplicate, = asyncio.run(copy_module.register_extensions(None))
            self.assertIsNone(duplicate._queue)
            self.assertEqual(len(provider._agent_insight_collectors), 1)
            first, last = (extension, duplicate) if shared else (duplicate, extension)
            asyncio.run(first.shutdown())
            asyncio.run(first.shutdown())
            self.assertFalse(options["queue"].closed)
            queue = options["queue"]
            queue.export([start(1, "old")])
            pending = start(2, "old")
            install(other, "second")
            self.assertTrue(os.path.samestat(original, path.stat()))
            queue.export([start(3, "new"), start(4, parent=pending.context), pending])
            install(other, "third")
            queue.export([start(5, "latest"), start(6, "new")])
            (plugin / "capture.json").write_text("{")
            queue.export([start(7, "invalid")])
            install(other, "third")
            queue.export([start(8, "recovered")])
            self.assertTrue(options["tracker"].force_flush())
            self.assertEqual(sent, [
                ((TRACE_URL, "Bearer " + BEARER), [1, 4, 2]),
                ((other, "Bearer second"), [3, 6]),
                ((other, "Bearer third"), [5, 8]),
            ])
            if shared:
                # Real installer and relay, overlapping sessions in the same SDK batch.
                home = plugin.parent.parent
                state = home / "insight-harbor-rail"
                bridge = REPO / "extensions/evaluation/benchmarks/harbor/enterprise_rail/bridge.py"
                spec = importlib.util.spec_from_file_location("installed_relay", bridge)
                relay_module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(relay_module)
                relay = relay_module.Relay(state, "c" * 32, "r" * 32)
                default = TRACE_URL.replace(":4311", ":14311")
                install(default, "existing")
                configs = [home / folder / plugin.name / "capture.json" for folder in ("extensions", "application_plugins")]
                configs.append(home / "config" / ".env")
                before = [file.read_bytes() for file in configs]
                source = TRACE_URL.replace(":4311", ":3002")
                worker = "http://worker.example:3002"
                routed = worker + source.split(":3002")[1]
                install(source, "device-key", AGENT_INSIGHT_JIUWEN_TRACE_ROUTING="1",
                        AGENT_INSIGHT_JIUWEN_WORKER_ORIGIN=worker)
                install(source, "device-key", AGENT_INSIGHT_JIUWEN_TRACE_ROUTING="1")
                self.assertEqual([file.read_bytes() for file in configs], before)
                key = hmac.new(b"device-key", b"jiuwen-trace-v1\nhttp://127.0.0.1:3002/v1/projects/default",
                               hashlib.sha256).hexdigest().encode()
                route = hashlib.sha256(key).hexdigest()

                def register(sid, trial=False):
                    data = {"session": sid, "traceRoute": route,
                            "traceProof": hmac.new(key, sid.encode(), hashlib.sha256).hexdigest()}
                    if trial:
                        data.update(trial="trial", cwd="/app", probe="/tmp/insight-harbor-" + "0" * 32)
                    return relay.dispatch("bind" if trial else "trace", "c" * 32, data)

                self.assertEqual(register("ordinary"), (200, {"traceRoute": route}))
                self.assertFalse(relay_module.session_marker(state, "ordinary").exists())
                self.assertEqual(register("ordinary", True)[0], 409)
                status, reply = register("benchmark", True)
                self.assertEqual(status, 200)
                self.assertEqual(reply["traceRoute"], route)
                relay.dispatch("close", "c" * 32, {"session": "benchmark", "lease": reply["lease"]})
                for sid in ("missing", "broken", "other"):
                    self.assertEqual(register(sid)[0], 200)
                normal, experimental = start(10, "unbound"), start(11, "ordinary")
                queue.export([normal, experimental, start(12, "benchmark"), start(13, parent=normal.context)])

                def marker(sid):
                    return state / "sessions" / ("trace-" + hashlib.sha256(sid.encode()).hexdigest())

                marker("broken").write_text("{")
                marker("other").write_bytes(marker("ordinary").read_bytes())
                queue.export([start(14, "broken"), start(15, "other")])
                target = state / f"trace-target-{route}.json"
                self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
                target.rename(state / "unavailable")
                queue.export([start(16, "missing"), start(17, "ordinary"), start(18, "daily"),
                              start(19, parent=experimental.context)])
                self.assertTrue(options["tracker"].force_flush())
                self.assertEqual(sent[3:], [
                    ((default, "Bearer existing"), [10, 13, 18]),
                    ((routed, "Bearer device-key"), [11, 12, 17, 19]),
                ])
            asyncio.run(last.shutdown())
            self.assertFalse(provider._agent_insight_collectors)
            self.assertTrue(queue.closed)
            self.assertEqual(provider.shutdown_observability.call_count, int(not shared))
            self.assertEqual(closed, [target for target, _ in sent])

    def test_conflicting_existing_extension_keeps_private_capture_and_discovery_unchanged(self):
        with tempfile.TemporaryDirectory(prefix="jiuwen-install-conflict-") as directory:
            root = pathlib.Path(directory)
            output = root / "distribution"
            script = REPO / "deploy/collectors/build-jiuwen.mjs"
            subprocess.run(["node", str(script), str(output)], check=True)
            conflict = root / "extensions" / "agent-insight-observability"
            (conflict / "extension.py").mkdir(parents=True)
            capture = conflict / "capture.json"
            metadata = conflict / "extension.yaml"
            dot_env = root / "config" / ".env"
            dot_env.parent.mkdir()
            capture.write_text("original settings")
            metadata.write_text("original extension")
            dot_env.write_text("original discovery")
            result = subprocess.run(["bash", str(output / "jiuwenswarm-setup.sh")], capture_output=True, env={
                **os.environ, "JIUWENSWARM_DATA_DIR": directory, "AGENT_INSIGHT_OTLP_TRACES_URL": TRACE_URL,
                "AGENT_INSIGHT_CAPTURE_TOKEN": BEARER, "AGENT_INSIGHT_PLATFORM_URL": "http://127.0.0.1:4311",
            })
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(capture.read_text(), "original settings")
            self.assertEqual(metadata.read_text(), "original extension")
            self.assertEqual(dot_env.read_text(), "original discovery")
