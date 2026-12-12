"""Stage optional Harbor Trial telemetry for the enrolled device to submit."""

import hashlib
import json
import os
from pathlib import Path
import re
import tempfile


LIMIT = 32 * 1024**2
SECRET_KEY = re.compile(r"(?:^|[-_. ])(?:api[-_]?key|authorization|auth|token|secret|password|passwd|private[-_]?key|cookie|email|account[-_]?id|user[-_]?id)(?:$|[-_. ])", re.I)
USAGE_KEY = re.compile(r"(?:^|[-_.])(?:input|output|cached|cache[-_]read|cache[-_]write|reasoning|tool|total)[-_.]?tokens?(?:[-_.]?count)?(?:$|[-_.])", re.I)
SECRET_VALUE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+|\b(?:sk|pk|api|ghp)[-_][A-Za-z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", re.I)
ASSIGNMENT = re.compile(r"""\b([\w-]*(?:api[-_]?key|token|secret|password|passwd))\s*([=:])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)""", re.I)
LOCAL_PATH = re.compile(r"""\b[A-Za-z]:[\\/][^\s"'`<>|*?]+|\\\\[^\s"'`<>|*?]+|/(?:home|Users)/[^\s/"'`]+(?:/[^\s/"'`]+)*""")
TOOL_DATA = {"tool.arguments", "tool.output", "input.value", "output.value", "witty.tool.input", "witty.tool.output"}


def sensitive(key):
    normalized = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", key)
    return (key.lower() == "key" or key.lower().endswith(("credential", "secret", "password", "token"))
            or SECRET_KEY.search(normalized)) and not USAGE_KEY.search(normalized)


def redact(value):
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        if isinstance(value.get("key"), str) and "value" in value:
            attribute = {"stringValue": "[redacted]"} if sensitive(value["key"]) else redact(value["value"])
            return {"key": value["key"], "value": attribute}
        return {key: "[redacted]" if sensitive(key) else redact(item) for key, item in value.items()}
    if isinstance(value, str):
        if value.lstrip().startswith(("{", "[")):
            try:
                encoded = json.loads(value)
            except ValueError:
                pass
            else:
                return json.dumps(redact(encoded), ensure_ascii=False)
        return LOCAL_PATH.sub("[LOCAL_PATH]", SECRET_VALUE.sub("[redacted]", ASSIGNMENT.sub(r"\1\2[redacted]", value)))
    return value


def bind_xiaoo(trace, spans, run_id):
    resources = trace["resourceSpans"]
    if len(resources) != 1:
        raise ValueError("Expected one xiaoO resource")
    session = "harbor:" + run_id
    trace_id = hashlib.sha256(session.encode()).hexdigest()[:32]

    def attribute(key, value):
        return {"key": key, "value": {"stringValue": value}}

    def session_attributes(attrs):
        keys = {"session.id", "witty.session.id", "agent.insight.client_id"}
        return [item for item in attrs if item.get("key") not in keys] + [
            attribute("session.id", session), attribute("witty.session.id", session)]

    def span_id(value):
        if not isinstance(value, str) or not re.fullmatch(r"[a-fA-F0-9]{16}", value):
            raise ValueError("Invalid xiaoO span ID")
        return hashlib.sha256(f"{session}:{value}".encode()).hexdigest()[:16]

    resource = resources[0].setdefault("resource", {})
    resource["attributes"] = session_attributes([item for item in resource.get("attributes", [])
                                                if item.get("key") not in {"service.name", "agent.insight.framework"}]) + [
        attribute("service.name", "harbor"), attribute("agent.insight.framework", "xiaoo"),
    ]
    for span in spans:
        span["traceId"] = trace_id
        span["spanId"] = span_id(span["spanId"])
        if span.get("parentSpanId"):
            span["parentSpanId"] = span_id(span["parentSpanId"])
        span["attributes"] = session_attributes(span.get("attributes", []))
        if any(item.get("key") == "gen_ai.span.kind" and item["value"].get("stringValue") == "tool"
               for item in span["attributes"]):
            for item in span["attributes"]:
                raw = item["value"].get("stringValue")
                if item["key"] in TOOL_DATA and isinstance(raw, str) and raw.lstrip().startswith(("{", "[")):
                    try:
                        json.loads(raw)
                    except ValueError:
                        item["value"]["stringValue"] = "[Truncated or invalid tool data]"
    return trace_id


def read_trace(path):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= LIMIT:
        raise ValueError("Missing or oversized Harbor Trace")
    return redact(json.loads(path.read_text(encoding="utf-8")))


def stage_trace_status(directory, run_id, status):
    try:
        directory.mkdir(mode=0o700, exist_ok=True)
        (directory / f"{run_id}.status").write_text(status, encoding="utf-8")
    except OSError:
        pass


def stage_trace(case, trial, directory):
    agent = case["agent"]
    run_id = case["runId"]
    if agent == "jiuwenswarm-enterprise":
        return
    native = agent in {"xiaoo", "jiuwenswarm"}
    filename = {"xiaoo": "xiaoo-trace.otlp.json", "jiuwenswarm": "jiuwen-trace.otlp.json"}.get(agent, "trajectory.json")
    source = trial / "agent" / filename
    try:
        if not source.exists():
            stage_trace_status(directory, run_id, "missing_trace" if native else "missing_atif")
            return
        directory.mkdir(mode=0o700, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=directory) as staging:
            target = Path(staging) / "trace"
            if native:
                trace = read_trace(source)
                spans = [span for resource in trace["resourceSpans"] for scope in resource.get("scopeSpans", [])
                         for span in scope.get("spans", [])]
                ids = {span.get("traceId") for span in spans}
                if len(ids) != 1:
                    raise ValueError("Expected one native Trace ID per Harbor Trial")
                trace_id = ids.pop()
                if not isinstance(trace_id, str) or not re.fullmatch(r"[a-f0-9]{32}", trace_id) or trace_id == "0" * 32:
                    raise ValueError("Invalid Harbor Trace ID")
                if agent == "xiaoo":
                    trace_id = bind_xiaoo(trace, spans, run_id)
                else:
                    services = {next((a["value"].get("stringValue") for a in group.get("resource", {}).get("attributes", [])
                                      if a.get("key") == "service.name"), None) for group in trace["resourceSpans"]}
                    if "jiuwenswarm" not in services or services - {"jiuwenswarm", "jiuwenswarm-gateway"}:
                        raise ValueError("Unexpected JiuwenSwarm trace source")
                target.write_text(json.dumps(trace, ensure_ascii=False), encoding="utf-8")
                suffix = "json"
            else:
                from atif_trace import convert, ExportTraceServiceRequest
                trajectory = Path(staging) / "trajectory.json"
                trajectory.write_text(json.dumps(read_trace(source), ensure_ascii=False), encoding="utf-8")
                execution = json.loads((trial / "result.json").read_text(encoding="utf-8")).get("agent_execution")
                selected = os.environ.get("DEVICE_HARBOR_OPENCODE_AGENT") if agent == "opencode-v2" else None
                convert(trajectory, target, "harbor:" + run_id, execution, opencode_agent=selected)
                request = ExportTraceServiceRequest.FromString(target.read_bytes())
                ids = {span.trace_id.hex() for resource in request.resource_spans for scope in resource.scope_spans for span in scope.spans}
                if len(ids) != 1:
                    raise ValueError("Expected one ATIF Trace ID per Harbor Trial")
                trace_id = ids.pop()
                suffix = "pb"
            if target.stat().st_size > LIMIT:
                raise ValueError("Encoded Harbor Trace exceeds the configured maximum")
            target.replace(directory / f"{run_id}.{suffix}")
            metadata = Path(staging) / "id"
            metadata.write_text(f"{trace_id}.{suffix}", encoding="utf-8")
            metadata.replace(directory / f"{run_id}.id")
    except (ImportError, OSError, ValueError, TypeError, AttributeError, KeyError, RecursionError):
        # Trace availability is independent of the official Trial score.
        stage_trace_status(directory, run_id, "conversion_failed")
