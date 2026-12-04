# coding: utf-8
# Copyright (c) 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Unit tests for Insight xiaoo-trace-collector buffer (no network)."""
from __future__ import annotations

import sys
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import otel_trace  # noqa: E402
import hooker_main  # noqa: E402
from otel_spans import SessionSpanBuffer  # noqa: E402


class CollectorBufferTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmpdir.cleanup)
        otel_trace.reset_buffers_for_tests()
        # Redirect buffer root via env for isolation
        import os

        os.environ["AGENT_INSIGHT_XIAOO_OTEL_BUF"] = self._tmpdir.name
        otel_trace.reset_buffers_for_tests()

    def tearDown(self) -> None:
        otel_trace.reset_buffers_for_tests()

    def test_note_and_build_spans(self) -> None:
        sid = "xiaoo:sess-collect-1"
        otel_trace.note_chat(sid, {"message": {"text": "hello user"}})
        otel_trace.note_stream(sid, "assistant reply", channel="llm_output")
        otel_trace.note_tool(
            sid,
            {
                "call": {"tool_name": "bash", "input": {"cmd": "ls"}, "call_id": "c1"},
                "outcome": {"output": "ok"},
            },
        )
        with otel_trace._LOCK:
            buf = otel_trace._BUFFERS.get("sess-collect-1")
        self.assertIsNotNone(buf)
        assert buf is not None
        self.assertTrue(buf.has_content())
        payload = buf.build_resource_spans()
        self.assertIn("resourceSpans", payload)
        spans = payload["resourceSpans"][0]["scopeSpans"][0]["spans"]
        self.assertGreaterEqual(len(spans), 2)
        scope = payload["resourceSpans"][0]["scopeSpans"][0]["scope"]["name"]
        self.assertEqual(scope, "agent-insight.xiaoo.otel")
        root_attrs = {
            item["key"]: item["value"]
            for item in spans[0]["attributes"]
        }
        self.assertEqual(root_attrs["agent.insight.trace.completed"], {"boolValue": True})

    def test_persist_reload(self) -> None:
        sid = "xiaoo:sess-persist"
        otel_trace.note_chat(sid, {"message": {"text": "persist me"}})
        with otel_trace._LOCK:
            otel_trace._BUFFERS.clear()
        path = Path(self._tmpdir.name) / "sess-persist.json"
        self.assertTrue(path.is_file())
        # flush without post — load and check
        loaded = SessionSpanBuffer.from_dict(
            __import__("json").loads(path.read_text(encoding="utf-8"))
        )
        self.assertEqual(loaded.user_text, "persist me")

    def test_completion_usage_survives_reload_and_attaches_once_per_llm_call(self) -> None:
        sid = "xiaoo:usage-run"
        with patch.object(hooker_main, "resolve_session_key", return_value=sid):
            hooker_main.handle_llm_complete_post({"response": {"message": {
                "text": None,
                "tool_calls": [{"call_id": "first"}, {"call_id": "second"}],
                "usage": {"prompt_tokens": 20, "completion_tokens": 4, "total_tokens": 24},
            }}})
            for call_id in ("first", "second"):
                otel_trace.note_tool(sid, {"call": {"tool_name": "bash", "call_id": call_id}})
            hooker_main.handle_llm_complete_post({"response": {"message": {
                "text": "done",
                "usage": {"prompt_tokens": 45, "completion_tokens": 0, "total_tokens": 45},
            }}})
            hooker_main.handle_llm_complete_post({"response": {"message": {"text": "no usage"}}})
        buf = otel_trace._load_persisted("usage-run")
        spans = buf.build_resource_spans()["resourceSpans"][0]["scopeSpans"][0]["spans"]
        models = [span for span in spans if span["name"].startswith("llm ")]
        tools = [span for span in spans if span["name"].startswith("tool ")]
        self.assertEqual(len(models), 3)
        self.assertEqual(len(tools), 2)
        self.assertTrue(all(span["parentSpanId"] == models[0]["spanId"] for span in tools))
        usage_attrs = [
            {attr["key"]: attr["value"]["intValue"] for attr in span["attributes"]
             if attr["key"].startswith("gen_ai.usage.")}
            for span in models
        ]
        self.assertEqual(usage_attrs, [
            {"gen_ai.usage.input_tokens": "20", "gen_ai.usage.output_tokens": "4", "gen_ai.usage.total_tokens": "24"},
            {"gen_ai.usage.input_tokens": "45", "gen_ai.usage.output_tokens": "0", "gen_ai.usage.total_tokens": "45"},
            {},
        ])

    def test_lifecycle_flush_flag(self) -> None:
        self.assertTrue(
            otel_trace.should_flush_lifecycle({"state": "idle", "outcome": "complete"})
        )
        self.assertTrue(otel_trace.should_flush_lifecycle({"state": "closed"}))

    def test_run_receipt_requires_activity_and_survives_upload(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {
            "AGENT_INSIGHT_XIAOO_ACTIVITY_DIR": directory,
        }):
            sid = "receipt-session"
            receipt = Path(directory) / f"{hashlib.sha256(sid.encode()).hexdigest()}.json"
            otel_trace.note_chat(sid, {"message": {"text": "input is not model activity"}})
            otel_trace.note_stream(sid, "   ")
            otel_trace.note_tool(sid, {})
            self.assertFalse(receipt.exists())
            otel_trace.note_tool(f"xiaoo:{sid}", {"call": {"tool_name": "file_edit"}})
            record = json.loads(receipt.read_text())
            self.assertEqual(record["sessionId"], sid)
            self.assertTrue(record["modelActivity"])
            self.assertIsInstance(record["observedAtMs"], int)
            self.assertEqual(set(record), {"sessionId", "modelActivity", "observedAtMs"})
            otel_trace.note_stream(sid, "private text must not appear in receipt")
            self.assertEqual(json.loads(receipt.read_text()), record)
            with patch.object(otel_trace, "post_otlp_traces", return_value=True):
                self.assertTrue(otel_trace.flush_session(sid))
            self.assertFalse((Path(self._tmpdir.name) / f"{sid}.json").exists())
            self.assertEqual(json.loads(receipt.read_text()), record)

    def test_receipt_failure_does_not_break_collection(self) -> None:
        with patch.dict(os.environ, {"AGENT_INSIGHT_XIAOO_ACTIVITY_DIR": self._tmpdir.name + "/missing"}):
            otel_trace.note_stream("receipt-unavailable", "still collected")
            self.assertTrue((Path(self._tmpdir.name) / "receipt-unavailable.json").exists())

    def test_user_only_has_no_trace_spans(self) -> None:
        buf = SessionSpanBuffer("sess-user-only")
        buf.on_user_message("hello only")
        self.assertTrue(buf.has_content())
        self.assertFalse(buf.has_trace_spans())

    def test_skill_tool_registers_only_a_real_origin(self) -> None:
        insight_home = Path(self._tmpdir.name) / "insight"
        client_home = insight_home / "client"
        client_home.mkdir(parents=True)
        (client_home / "config.json").write_text(json.dumps({"clientId": "client-xiaoo"}), encoding="utf-8")
        skill_dir = Path(self._tmpdir.name) / "project" / ".xiaoo" / "skills" / "demo.skill"
        skill_dir.mkdir(parents=True)
        (skill_dir / "SKILL.md").write_text("# demo", encoding="utf-8")
        with patch.dict(os.environ, {"AGENT_INSIGHT_HOME": str(insight_home)}):
            buf = SessionSpanBuffer("skill-origin")
            buf.on_tool(name="load_skill", arguments={"name": "demo.skill", "path": str(skill_dir)})
            payload = buf.build_resource_spans()
        spans = payload["resourceSpans"][0]["scopeSpans"][0]["spans"]
        tool = next(span for span in spans if span["name"] == "tool load_skill")
        attrs = {item["key"]: item["value"] for item in tool["attributes"]}
        self.assertEqual(attrs["skill.name"], {"stringValue": "demo.skill"})
        self.assertEqual(attrs["agent.insight.client_id"], {"stringValue": "client-xiaoo"})
        origin_ref = attrs["skill.origin_ref"]["stringValue"]
        registry = json.loads((client_home / "skill-origins.json").read_text(encoding="utf-8"))
        self.assertEqual(registry["origins"][origin_ref]["targetDir"], str(skill_dir.resolve()))

    def test_flush_skips_user_only_without_post(self) -> None:
        sid = "xiaoo:sess-user-only-flush"
        otel_trace.note_chat(sid, {"message": {"text": "alone"}})
        posts: list[object] = []

        def _fake_post(payload):
            posts.append(payload)
            return True

        import otlp_http

        orig = otlp_http.post_otlp_traces
        otlp_http.post_otlp_traces = _fake_post  # type: ignore
        # flush_session imports post from otlp_http at call time via module attr
        import otel_trace as ot

        orig_fn = ot.post_otlp_traces
        ot.post_otlp_traces = _fake_post  # type: ignore
        try:
            ok = otel_trace.flush_session(sid)
            self.assertFalse(ok)
            self.assertEqual(posts, [])
        finally:
            ot.post_otlp_traces = orig_fn  # type: ignore
            otlp_http.post_otlp_traces = orig  # type: ignore


if __name__ == "__main__":
    unittest.main()
