import asyncio
import base64
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from autogen_agentchat.conditions import TextMentionTermination
from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_core import FunctionCall
from autogen_core.models import CreateResult, RequestUsage
from autogen_ext.models.replay import ReplayChatCompletionClient
from opentelemetry import trace
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest, ExportTraceServiceResponse
from opentelemetry.sdk.trace import TracerProvider

from agent_insight_autogen import AutoGenTrace, AssistantAgent


class AutoGenCollectorTest(unittest.TestCase):
    def test_replay_team_exports_task_agents_and_model_usage(self):
        route = "/v1/projects/default/observation/otlp/v1/traces"
        captures = []

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                if self.path != route or self.headers.get("Authorization") != "Bearer fixture-key":
                    self.send_response(410)
                    self.end_headers()
                    return
                body = self.rfile.read(int(self.headers["Content-Length"]))
                packet = ExportTraceServiceRequest.FromString(body)
                captures.append((self.path, self.headers["Authorization"], packet, body))
                reply = ExportTraceServiceResponse().SerializeToString()
                self.send_response(200)
                self.send_header("Content-Type", "application/x-protobuf")
                self.send_header("Content-Length", str(len(reply)))
                self.end_headers()
                self.wfile.write(reply)

            def log_message(self, *_):
                pass

        async def lookup_order(order_id: str) -> str:
            return "Order " + order_id + " shipped"

        async def run_team(insight):
            researcher = AssistantAgent("researcher", tools=[lookup_order], model_client=ReplayChatCompletionClient([
                CreateResult(finish_reason="function_calls", content=[
                    FunctionCall(id="lookup-A42", name="lookup_order", arguments='{"order_id":"A42"}'),
                ], usage=RequestUsage(prompt_tokens=12, completion_tokens=4), cached=False),
            ], model_info={"vision": False, "function_calling": True, "json_output": False,
                          "family": "unknown", "structured_output": False}))
            reviewer = AssistantAgent("reviewer", model_client=ReplayChatCompletionClient([
                CreateResult(finish_reason="stop", content="Verified shipment",
                             usage=RequestUsage(prompt_tokens=9, completion_tokens=2), cached=False),
            ]))
            team = RoundRobinGroupChat(
                [researcher, reviewer],
                termination_condition=TextMentionTermination("Verified shipment", sources=["reviewer"]),
                max_turns=2,
            )
            return await insight.run(team, task="Check order A42", task_id="fixture-order", name="Order team")

        provider = TracerProvider()
        with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as receiver:
            thread = threading.Thread(target=receiver.serve_forever)
            thread.start()
            try:
                origin = f"http://127.0.0.1:{receiver.server_port}"
                with patch.object(trace, "get_tracer_provider", return_value=provider), patch.dict(os.environ, {
                    "AGENT_INSIGHT_URL": origin, "AGENT_INSIGHT_API_KEY": "fixture-key",
                }, clear=True):
                    with AutoGenTrace.from_env(env_file=None, provider=provider) as insight:
                        result = asyncio.run(run_team(insight))
                self.assertEqual(result.messages[-1].content, "Verified shipment")
                self.assertTrue(any(message.content == "Order A42 shipped" for message in result.messages))
            finally:
                provider.shutdown()
                receiver.shutdown()
                thread.join()

        self.assertTrue(captures)
        self.assertTrue(all(path == route and authorization == "Bearer fixture-key" for path, authorization, _, _ in captures))
        spans = [
            (span, {attr.key: getattr(attr.value, attr.value.WhichOneof("value")) for attr in span.attributes})
            for _, _, packet, _ in captures
            for resource in packet.resource_spans
            for scope in resource.scope_spans
            for span in scope.spans
        ]
        root, root_attrs = next((span, attrs) for span, attrs in spans if attrs.get("agent.insight.span.kind") == "workflow")
        self.assertEqual(root.name, "Order team")
        self.assertEqual(json.loads(root_attrs["input.value"]), "Check order A42")
        self.assertEqual(root_attrs["session.id"], "fixture-order")
        self.assertTrue(root_attrs["agent.insight.trace.completed"])
        self.assertTrue(all(span.trace_id == root.trace_id and attrs["agent.insight.framework"] == "autogen" for span, attrs in spans))
        agents = {attrs["gen_ai.agent.name"]: span
                  for span, attrs in spans if attrs.get("agent.insight.span.kind") == "agent"}
        self.assertEqual(set(agents), {"researcher", "reviewer"})
        self.assertTrue(all(span.parent_span_id == root.span_id for span in agents.values()))
        calls = {span.parent_span_id: attrs for span, attrs in spans if attrs.get("agent.insight.span.kind") == "llm"}
        self.assertEqual(calls[agents["researcher"].span_id]["gen_ai.usage.input_tokens"], 12)
        self.assertEqual(calls[agents["reviewer"].span_id]["gen_ai.usage.output_tokens"], 2)
        self.assertEqual(json.loads(calls[agents["reviewer"].span_id]["output.value"]), "Verified shipment")
        tool, tool_attrs = next((span, attrs) for span, attrs in spans if attrs.get("gen_ai.tool.name") == "lookup_order")
        self.assertEqual(tool.parent_span_id, agents["researcher"].span_id)
        self.assertEqual(tool_attrs["gen_ai.tool.call.id"], "lookup-A42")
        if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
            Path(fixture).write_text(json.dumps([base64.b64encode(body).decode("ascii") for _, _, _, body in captures]))


if __name__ == "__main__":
    unittest.main()
