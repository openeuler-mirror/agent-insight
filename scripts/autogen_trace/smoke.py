"""Run real AgentChat teams with deterministic local model responses."""
import asyncio
import json
import os
import sys
from pathlib import Path
from importlib.metadata import version

from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_core import FunctionCall
from autogen_core import CancellationToken
from autogen_core.models import CreateResult, RequestUsage
from autogen_ext.models.replay import ReplayChatCompletionClient
from google.protobuf.json_format import MessageToDict
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter, SpanExportResult
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans
from agent_insight_autogen import AssociationProcessor, AutoGenBatchSpanProcessor, ObservedAgent, ObservedModel, task_scope, configure


class Capture(SpanExporter):
    def __init__(self):
        self.spans = []

    def export(self, spans):
        self.spans.extend(spans)
        return SpanExportResult.SUCCESS


def lookup(query: str) -> str:
    if query == "fail":
        raise ValueError("intentional tool failure")
    return "found:" + query


async def run(task_id, fail=False):
    first = CreateResult(finish_reason="function_calls", content=[FunctionCall(id="call-1", name="lookup", arguments=json.dumps({"query": "fail" if fail else "Trace"}))],
                         usage=RequestUsage(prompt_tokens=11, completion_tokens=3), cached=False)
    a = ObservedAgent(AssistantAgent("researcher", model_client=ObservedModel(ReplayChatCompletionClient([first], model_info={"vision": False, "function_calling": True, "json_output": False, "structured_output": False, "family": "unknown"}), "local-replay"), tools=[lookup]))
    b = ObservedAgent(AssistantAgent("reviewer", model_client=ObservedModel(ReplayChatCompletionClient(["reviewed"]), "local-replay")))
    team = RoundRobinGroupChat([a, b], termination_condition=MaxMessageTermination(3))
    with task_scope("Research Trace", os.environ.get("AUTOGEN_TEST_RUN", "") + task_id) as span:
        result = await team.run(task="Research Trace")
        span.set_attribute("output.value", result.messages[-1].content)


async def main():
    await asyncio.gather(run("autogen-smoke-normal"), run("autogen-smoke-failure", True))
    streaming = ObservedAgent(AssistantAgent("streamer", model_client=ObservedModel(ReplayChatCompletionClient(["streamed answer"]), "local-replay"), model_client_stream=True))
    with task_scope("Stream", os.environ.get("AUTOGEN_TEST_RUN", "") + "autogen-smoke-stream") as span:
        result = await streaming.run(task="Stream")
        span.set_attribute("output.value", result.messages[-1].content)

    class SlowModel(ReplayChatCompletionClient):
        async def create(self, *args, **kwargs):
            await asyncio.sleep(60)

    started = asyncio.Event()
    async def cancelled():
        agent = ObservedAgent(AssistantAgent("cancelled", model_client=ObservedModel(SlowModel(["unused"]), "local-replay")))
        with task_scope("Cancel", os.environ.get("AUTOGEN_TEST_RUN", "") + "autogen-smoke-cancel"):
            started.set()
            await agent.run(task="Cancel")
    pending = asyncio.create_task(cancelled())
    await started.wait()
    await asyncio.sleep(0)
    pending.cancel()
    try:
        await pending
    except asyncio.CancelledError:
        pass


if __name__ == "__main__":
    provider = TracerProvider(resource=Resource.create({"service.name": "autogen"}))
    capture = Capture()
    provider.add_span_processor(AssociationProcessor())
    provider.add_span_processor(AutoGenBatchSpanProcessor(capture))
    if os.environ.get("AUTOGEN_TEST_ENDPOINT"):
        configure(os.environ["AUTOGEN_TEST_ENDPOINT"], os.environ["AUTOGEN_TEST_KEY"], provider)
    else:
        trace.set_tracer_provider(provider)
    asyncio.run(main())
    assert provider.force_flush()
    body = MessageToDict(encode_spans(capture.spans))
    target = Path(sys.argv[1])
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(body), encoding="utf-8")
    assert provider.force_flush()
    provider.shutdown()
    print(version("autogen-agentchat"), "spans:", len(capture.spans), "fixture:", target)
