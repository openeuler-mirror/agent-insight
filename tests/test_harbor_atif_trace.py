import json
import tempfile
import unittest
from pathlib import Path

from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

from services.harbor.atif_trace import convert, prepare_step_times


class HarborTraceTimingTest(unittest.TestCase):
    def spans(self, execution=None, timed=True):
        steps = [{"source": "user"}, {"source": "agent"}, {"source": "agent"}]
        if timed:
            steps[1]["timestamp"] = "2026-11-26T01:56:58Z"
            steps.append({"source": "agent", "timestamp": "2026-11-26T01:57:17Z"})
        with tempfile.TemporaryDirectory() as directory:
            source, target = Path(directory) / "trajectory.json", Path(directory) / "trace.pb"
            source.write_text(json.dumps({"agent": {"name": "opencode"}, "steps": steps}))
            convert(source, target, "harbor:run-1", execution)
            payload = ExportTraceServiceRequest.FromString(target.read_bytes())
            return payload.resource_spans[0].scope_spans[0].spans

    def test_open_code_untimed_user_message(self):
        timing = {"started_at": "2026-11-26T01:56:51.833261Z", "finished_at": "2026-11-26T01:57:19.579208Z"}
        root, *children = self.spans(timing)
        self.assertEqual(root.end_time_unix_nano - root.start_time_unix_nano, 27_745_947_000)
        self.assertTrue(all(root.start_time_unix_nano <= span.start_time_unix_nano
                            <= span.end_time_unix_nano <= root.end_time_unix_nano for span in children))
        self.assertEqual(children[0].start_time_unix_nano, 1_795_658_218_000_000_000)

    def test_opencode_tools_keep_their_step_when_times_are_equal(self):
        step = {"source": "agent", "timestamp": "2026-11-26T01:56:58Z"}
        steps = [{"source": "user", "message": "Inspect the file"}, dict(step, tool_calls=[
            {"function_name": "read"}, {"function_name": "shell"}]), dict(step, tool_calls=[{"function_name": "edit"}])]
        with tempfile.TemporaryDirectory() as directory:
            source, target = Path(directory) / "trajectory.json", Path(directory) / "trace.pb"
            source.write_text(json.dumps({"agent": {"name": "opencode"}, "steps": steps}))
            convert(source, target, "harbor:test-tools")
            root, first, read, shell, second, edit = ExportTraceServiceRequest.FromString(
                target.read_bytes()).resource_spans[0].scope_spans[0].spans
        self.assertEqual([first.parent_span_id, second.parent_span_id], [root.span_id, root.span_id])
        self.assertEqual([read.parent_span_id, shell.parent_span_id, edit.parent_span_id],
                         [first.span_id, first.span_id, second.span_id])

    def test_fallback_to_recorded_steps(self):
        root, *_ = self.spans()
        self.assertEqual(root.end_time_unix_nano - root.start_time_unix_nano, 19_000_000_000)

    def test_no_recorded_time(self):
        with self.assertRaisesRegex(ValueError, "No recorded time"):
            self.spans(timed=False)

    def test_nested_agent_uses_its_own_first_timed_step(self):
        child = {"steps": [{"source": "user"}, {"timestamp": "2026-11-26T01:57:10Z"}]}
        prepare_step_times({"steps": [{"timestamp": "2026-11-26T01:56:51Z"}],
                            "subagent_trajectories": [child]})
        self.assertEqual(child["steps"][0]["timestamp"], "2026-11-26T01:57:10+00:00")
