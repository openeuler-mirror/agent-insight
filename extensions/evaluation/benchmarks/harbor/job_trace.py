"""Stage optional Harbor Trial telemetry for the enrolled device to submit."""

import hashlib
import json
import os
from pathlib import Path
import re
import tempfile


LIMIT = 32 * 1024**2
SECRET_KEY = re.compile(r"^(?:authorization|(?:api[-_ ]?)?key|.*(?:token|password|secret|credential))$", re.I)
SECRET_VALUE = re.compile(r"\b(Bearer\s+|(?:sk|ghp)-)[A-Za-z0-9_./+\-=]{12,}", re.I)


def redact(value):
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        if isinstance(value.get("key"), str) and "value" in value:
            attribute = {"stringValue": "[redacted]"} if SECRET_KEY.fullmatch(value["key"]) else redact(value["value"])
            return {"key": value["key"], "value": attribute}
        return {key: "[redacted]" if SECRET_KEY.fullmatch(key) else redact(item) for key, item in value.items()}
    if isinstance(value, str):
        if value.lstrip().startswith(("{", "[")):
            try:
                encoded = json.loads(value)
            except ValueError:
                pass
            else:
                return json.dumps(redact(encoded), ensure_ascii=False)
        return SECRET_VALUE.sub(r"\1[redacted]", value)
    return value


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
                    trace_id = hashlib.sha256(("harbor:" + run_id).encode()).hexdigest()[:32]
                    for span in spans:
                        span["traceId"] = trace_id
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
