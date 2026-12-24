"""Run one Process CLI session and collect native OTLP from sandbox loopback."""
import gzip
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4

from jiuwen_trace import retain_trial_spans

from google.protobuf.json_format import MessageToDict
from google.protobuf.message import DecodeError
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest


MAX_TRACE_BYTES = 16 * 1024 * 1024
SESSION_ATTRIBUTE = "openjiuwen.execution.subject.session_id"


class TraceReceiver(BaseHTTPRequestHandler):
    timeout = 5

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.path != "/v1/traces" or not 0 < length <= MAX_TRACE_BYTES:
                self.send_error(400)
                return
            data = self.rfile.read(length)
            if self.headers.get("Content-Encoding") == "gzip":
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
                    data = stream.read(MAX_TRACE_BYTES + 1)
            if self.server.trace_bytes + len(data) > MAX_TRACE_BYTES:
                self.send_error(413)
                return
            self.server.request_body.MergeFrom(ExportTraceServiceRequest.FromString(data))
            self.server.trace_bytes += len(data)
        except (ValueError, OSError, EOFError, DecodeError):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/x-protobuf")
        self.end_headers()
        signal_trial_trace(self.server)

    def log_message(self, *_):
        pass


def session_trace_id(message, session):
    """Match the native Agent session to its trace, whose root may belong to the Gateway."""
    agent_ids, root_ids = set(), set()
    for resource in message.resource_spans:
        service = next((a.value.string_value for a in resource.resource.attributes if a.key == "service.name"), "")
        for scope in resource.scope_spans:
            for span in scope.spans:
                if not span.parent_span_id:
                    root_ids.add(span.trace_id)
                if service == "jiuwenswarm" and any(
                    a.key == SESSION_ATTRIBUTE and a.value.string_value == session for a in span.attributes
                ):
                    agent_ids.add(span.trace_id)
    matches = agent_ids & root_ids
    return next(iter(matches)) if len(matches) == 1 else None


def signal_trial_trace(server):
    pending = getattr(server, "pending_trace", None)
    if pending:
        session, ready = pending
        if session_trace_id(server.request_body, session):
            try:
                ready.touch()
            except OSError:
                # The bounded Gateway wait can expire without invalidating the trace.
                return
            server.pending_trace = None


def save_trace(message, session, path):
    """Preserve the native Gateway and Agent parentage for the completed session."""
    trace_id = session_trace_id(message, session)
    if not trace_id:
        return
    for index in range(len(message.resource_spans) - 1, -1, -1):
        resource = message.resource_spans[index]
        for scope in resource.scope_spans:
            for pos in range(len(scope.spans) - 1, -1, -1):
                if scope.spans[pos].trace_id != trace_id:
                    del scope.spans[pos]
        if not any(scope.spans for scope in resource.scope_spans):
            del message.resource_spans[index]
    data = MessageToDict(message)
    # Protobuf's generic JSON formatter uses base64 for bytes; OTLP/JSON IDs use hex.
    for resource, encoded_resource in zip(message.resource_spans, data.get("resourceSpans", [])):
        for scope, encoded_scope in zip(resource.scope_spans, encoded_resource.get("scopeSpans", [])):
            for span, encoded in zip(scope.spans, encoded_scope.get("spans", [])):
                encoded["traceId"] = span.trace_id.hex()
                encoded["spanId"] = span.span_id.hex()
                if span.parent_span_id:
                    encoded["parentSpanId"] = span.parent_span_id.hex()
                for link, encoded_link in zip(span.links, encoded.get("links", [])):
                    encoded_link.update(traceId=link.trace_id.hex(), spanId=link.span_id.hex())
    retain_trial_spans(data, session)
    payload = json.dumps(data, ensure_ascii=False).encode()
    if len(payload) <= MAX_TRACE_BYTES:
        pending = path.with_suffix(".tmp")
        pending.write_bytes(payload)
        pending.replace(path)


def pin_stdio_command(server, runtime_bin):
    command = server.get("command")
    if str(server.get("transport", "")).strip().lower() != "stdio" or not isinstance(command, str):
        return False
    command = command.strip()
    if not command or "/" in command:
        return False
    executable = runtime_bin / command
    if not executable.is_file() or not os.access(executable, os.X_OK):
        return False
    server["command"] = str(executable)
    return True


def run(instruction, trace_path, reliability_bridge=None):
    """Use the regular Process CLI or the per-Trial Gateway for the native Rail."""
    skill_trial = bool(os.environ.get("INSIGHT_BENCHMARK_SKILL"))
    workspace = str(Path.cwd())
    runtime_bin = Path(sys.executable).parent
    with TemporaryDirectory(prefix="jiuwen-harbor-") as data_dir, HTTPServer(("127.0.0.1", 0), TraceReceiver) as server:
        server.request_body = ExportTraceServiceRequest()
        server.trace_bytes = 0
        receiver = Thread(target=server.serve_forever, daemon=True)
        receiver.start()
        try:
            profile = Path("/opt/insight-jiuwen-profile")
            shutil.copytree(profile, data_dir, dirs_exist_ok=True)
            env = {
                **os.environ,
                "JIUWENSWARM_DATA_DIR": data_dir,
                "EXTENSION_DIRS": ";".join(map(str, [Path(__file__).parent / "extensions",
                    Path(data_dir) / "extensions", *sorted(Path(data_dir).glob("extra-extensions-*"))])),
                "OTEL_ENABLED": "true",
                "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL": "http/protobuf",
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": f"http://127.0.0.1:{server.server_port}/v1/traces",
                "AGENT_INSIGHT_OTLP_PROTOCOL": "http",
                "AGENT_INSIGHT_OTLP_ENDPOINT": f"http://127.0.0.1:{server.server_port}/v1/traces",
                "HF_HUB_OFFLINE": "1",
                "LITELLM_LOCAL_MODEL_COST_MAP": "True",
            }
            for key in ("AGENT_INSIGHT_API_KEY", "OTEL_EXPORTER_OTLP_HEADERS", "OTEL_EXPORTER_OTLP_TRACES_HEADERS"):
                env.pop(key, None)
            subprocess.run(
                [sys.executable, "-c", "from jiuwenswarm.common.utils import init_user_workspace; init_user_workspace(overwrite=False)"],
                env=env, check=True, stdout=subprocess.DEVNULL,
            )
            import yaml

            settings = profile / "settings.json"
            path = Path(data_dir) / "config/config.yaml"
            config = yaml.safe_load(path.read_text()) or {}
            if settings.is_file():
                config.update(json.loads(settings.read_text()))
            config.setdefault("extensions", {})["extension_dirs"] = env["EXTENSION_DIRS"]
            if reliability_bridge or skill_trial:
                # Gateway workers read native single-agent settings from the Trial workspace.
                observation = config.setdefault("observability", {})
                observation.setdefault("agent", {})["enabled"] = True
                observation.update(exporter="otlp_http", endpoint=env["AGENT_INSIGHT_OTLP_ENDPOINT"],
                                   service_name="jiuwenswarm", sample_rate=1.0)
            config.setdefault("models", {})["defaults"] = [{
                "model_id": "mdl_default_primary",
                "model_client_config": {
                    "model_name": env["MODEL_NAME"],
                    "api_base": env["API_BASE"],
                    "api_key": "${API_KEY}",
                    "client_provider": env["MODEL_PROVIDER"],
                    "endpoint_profile": env["ENDPOINT_PROFILE"],
                },
                "model_config_obj": {},
            }]
            servers = [server for server in config.get("mcp", {}).get("servers", []) if isinstance(server, dict)]
            for mcp_server in servers:
                pin_stdio_command(mcp_server, runtime_bin)
            path.write_text(yaml.safe_dump(config, allow_unicode=True))
            if reliability_bridge or skill_trial:
                # The Gateway gives its own YAML trace overrides precedence over OTEL environment variables.
                gateway_path = Path(data_dir) / "infra/config/config.yaml"
                gateway_path.parent.mkdir(parents=True, exist_ok=True)
                gateway_config = yaml.safe_load(gateway_path.read_text()) if gateway_path.is_file() else {}
                gateway_config = gateway_config or {}
                gateway_config.setdefault("telemetry", {}).setdefault("traces", {}).update(
                    exporter="otlp", protocol="http", endpoint=env["AGENT_INSIGHT_OTLP_ENDPOINT"],
                )
                gateway_path.write_text(yaml.safe_dump(gateway_config, allow_unicode=True))


            selected_mcp = {server["name"] for server in servers if isinstance(server.get("name"), str) and server.get("enabled", True)}
            state = Path(data_dir) / "agent/workspace/mcp/state.json"
            if state.is_file():
                mcp_state = json.loads(state.read_text())
                state_changed = False
                for name, record in mcp_state.get("mcp", {}).items():
                    if record.get("state") == "connected" and record.get("enabled", True):
                        selected_mcp.add(name)
                        if pin_stdio_command(record, runtime_bin):
                            state_changed = True
                    else:
                        selected_mcp.discard(name)
                if state_changed:
                    state.write_text(json.dumps(mcp_state, ensure_ascii=False))
            with (Path(data_dir) / "config" / ".env").open("a") as config:
                config.write("\n")
                # The personal Gateway launcher rebuilds child EXTENSION_DIRS from this dotenv.
                for key in ("MODEL_NAME", "API_KEY", "API_BASE", "MODEL_PROVIDER", "ENDPOINT_PROFILE", "EXTENSION_DIRS"):
                    config.write(f"{key}={json.dumps(env[key], ensure_ascii=False)}\n")
            request_id = str(uuid4())
            request = {
                "schema_version": "0.1", "request_id": request_id, "type": "run",
                "mode": "agent.code.normal", "input": instruction, "model": env["MODEL_NAME"],
                "mcp": sorted(selected_mcp),
                "workspace": {"cwd": workspace, "project_dir": workspace, "trusted_dirs": [workspace]},
            }
            if reliability_bridge or skill_trial:
                request["session_id"] = "harbor-" + uuid4().hex[:12]
                if skill_trial:
                    # The Gateway can finish the chat before OTLP exports the root span.
                    ready = Path(data_dir) / "trial-trace-ready"
                    server.pending_trace = (request["session_id"], ready)
                    request["trace_ready"] = str(ready)
                bridge = Path(__file__).parent if skill_trial else reliability_bridge
                command = [sys.executable, str(bridge / "gateway_run.py"),
                           str(trace_path.with_name("jiuwen-gateway.log"))]
            else:
                command = [str(runtime_bin / "jiuwenswarm-process"), "--run-json", "-"]
            result = subprocess.run(command, input=json.dumps(request), text=True,
                                    stdout=subprocess.PIPE, env=env)
        finally:
            server.shutdown()
            receiver.join()
        records = (json.loads(line) for line in result.stdout.splitlines() if line.strip())
        terminal = next((record for record in records if record.get("type") == "result"), {})
        received_spans = sum(len(scope.spans) for resource in server.request_body.resource_spans for scope in resource.scope_spans)
        gateway_spans = sum(len(scope.spans) for resource in server.request_body.resource_spans
                            if any(a.key == "service.name" and a.value.string_value == "jiuwenswarm-gateway"
                                   for a in resource.resource.attributes) for scope in resource.scope_spans)
        if terminal.get("request_id") == request_id and terminal.get("session_id"):
            if "answer" in terminal:
                trace_path.with_name("jiuwen-answer.json").write_text(
                    json.dumps({"answer": terminal["answer"], "error": terminal.get("error")}, ensure_ascii=False),
                    encoding="utf-8",
                )
            try:
                save_trace(server.request_body, terminal["session_id"], trace_path)
            except (ValueError, OSError) as exc:
                print(f"JiuwenSwarm Trace could not be saved: {exc}", file=sys.stderr)
        try:
            trace_path.with_name("jiuwen-trace-collector.log").write_text(
                f"received_bytes={server.trace_bytes} received_spans={received_spans} gateway_spans={gateway_spans} saved={trace_path.is_file()}\n",
                encoding="utf-8",
            )
        except OSError as exc:
            print(f"JiuwenSwarm Trace collector log could not be saved: {exc}", file=sys.stderr)
        if skill_trial and not result.returncode:
            if terminal.get("request_id") != request_id or terminal.get("session_id") != request["session_id"]:
                raise RuntimeError("Unexpected Benchmark Skill session")
            trace_path.with_name("jiuwen-skill.json").write_text(json.dumps({"loaded": terminal["loaded"]}))
        if (reliability_bridge and not result.returncode and terminal.get("status") == "completed"
                and terminal.get("request_id") == request_id and terminal.get("session_id") == request["session_id"]):
            receipt = {"sessionId": terminal["session_id"], "outcome": "succeeded"}
            trace_path.with_name("jiuwen-reliability-completion.json").write_text(json.dumps(receipt), encoding="utf-8")
        if result.returncode or terminal.get("status") != "completed":
            error = terminal.get("error") or {}
            code = str(error.get("code", "")) if isinstance(error, dict) else ""
            if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", code):
                code = "NO_RESULT" if not terminal else "EXECUTION_FAILED"
            detail = str(error.get("message", "")) if isinstance(error, dict) else str(error)
            hints = (
                ("auth", r"AuthenticationError|Unauthorized|Forbidden|invalid API key"),
                ("rate_limit", r"RateLimitError|Too Many Requests"),
                ("timeout", r"TimeoutError|timed out"),
                ("connection", r"ConnectionRefusedError|Connection refused|APIConnectionError"),
            )
            hint = next((name for name, pattern in hints if re.search(pattern, detail, re.I)), "")
            print(("JIUWEN_PROCESS_FAILURE " + code + " " + hint).rstrip(), file=sys.stderr)
            return result.returncode or 1
        return 0


if __name__ == "__main__":
    bridge = Path(sys.argv[3]) if len(sys.argv) == 4 else None
    sys.exit(run(json.loads(Path(sys.argv[1]).read_text()), Path(sys.argv[2]), bridge))
