"""Convert an archived Harbor ATIF trace into an Insight OTLP request."""
import json
from datetime import datetime, timezone
from pathlib import Path
import sys

from harbor_atif2otel import convert_trajectory
from harbor_atif2otel.ids import sha256_span_id, trajectory_span_seed
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest


def timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed if parsed.timestamp() > 0 else None


def prepare_step_times(trajectory, start=None, end=None, fallback=None):
    steps = trajectory.get("steps", [])
    active = [step for step in steps if not step.get("is_copied_context")] or steps
    times = [timestamp(step.get("timestamp")) for step in active]
    observed = [value for value in times if value is not None]
    if start and end and start <= end:
        observed.extend([start, end])
    if not observed and fallback:
        observed.append(fallback)
    if not observed:
        raise ValueError("No recorded time for the ATIF steps or Harbor Agent execution")
    start, end = min(observed), max(observed)
    previous = start
    for step, value in zip(active, times):
        if value is None:
            # The converter uses Unix epoch for an untimed ATIF step.
            step["timestamp"] = previous.isoformat()
        else:
            previous = value
    for child in trajectory.get("subagent_trajectories", []):
        if child.get("steps"):
            prepare_step_times(child, fallback=start)
    return start, end


def unix_nanos(value):
    delta = value - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return ((delta.days * 86400 + delta.seconds) * 1000000 + delta.microseconds) * 1000


def link_opencode_tools(trajectory, spans):
    if trajectory.get("agent", {}).get("name") != "opencode":
        return
    by_id = {span.span_id: span for span in spans}
    seed = trajectory_span_seed(trajectory, spans[0].trace_id.hex())
    steps = trajectory["steps"]
    active = [step for step in steps if not step.get("is_copied_context")] or steps
    for index, step in enumerate(active):
        model_id = sha256_span_id(f"{seed}:llm:{index}")
        if model_id not in by_id:
            continue
        for ordinal, _ in enumerate(step.get("tool_calls", [])):
            tool = by_id.get(sha256_span_id(f"{seed}:tool:{index}:{ordinal}"))
            if tool is not None:
                tool.parent_span_id = model_id


def convert(source, destination, session_id, execution=None, *, opencode_agent=None):
    with source.open(encoding="utf-8") as stream:
        trajectory = json.load(stream)
    if not isinstance(trajectory, dict) or not trajectory.get("steps"):
        raise ValueError("ATIF has no trajectory steps")
    execution = execution or {}
    start, end = prepare_step_times(trajectory, timestamp(execution.get("started_at")),
                                    timestamp(execution.get("finished_at")))
    resource = convert_trajectory(trajectory, trace_seed=session_id, service_name="harbor")
    if not any(scope.spans for scope in resource.scope_spans):
        raise ValueError("ATIF conversion produced no spans")
    attribute = resource.resource.attributes.add()
    attribute.key = "witty.session.id"
    attribute.value.string_value = session_id
    if trajectory.get("agent", {}).get("name") == "opencode" or opencode_agent:
        attribute = resource.resource.attributes.add()
        attribute.key = "agent.insight.framework"
        attribute.value.string_value = "opencode"
    for scope in resource.scope_spans:
        if scope.spans:
            link_opencode_tools(trajectory, scope.spans)
        for span in scope.spans:
            if not span.parent_span_id:
                span.start_time_unix_nano = unix_nanos(start)
                span.end_time_unix_nano = unix_nanos(end)
                if opencode_agent:
                    # ATIF records the harness name from the adapter. Preserve the actual CLI Agent in the Trace index.
                    labels = {"agent.name": opencode_agent, "framework": "opencode"}
                    for key, value in labels.items():
                        attribute = next((item for item in span.attributes if item.key == key), None)
                        if attribute is None:
                            attribute = span.attributes.add()
                            attribute.key = key
                        attribute.value.string_value = value
                terminal = span.attributes.add()
                terminal.key = "agent.insight.trace.completed"
                terminal.value.bool_value = True
    destination.write_bytes(ExportTraceServiceRequest(resource_spans=[resource]).SerializeToString())


if __name__ == "__main__":
    timing = json.loads(Path(sys.argv[4]).read_text()) if len(sys.argv) > 4 else None
    convert(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], timing)
