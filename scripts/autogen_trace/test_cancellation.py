"""Real AgentChat cancellation exported through the SDK as OTLP JSON."""
import asyncio
import base64
from contextlib import aclosing
import json
import signal
from pathlib import Path
import sys

from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.messages import ModelClientStreamingChunkEvent
from autogen_core import CancellationToken
from autogen_ext.models.replay import ReplayChatCompletionClient
from google.protobuf.json_format import MessageToDict
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

import agent_insight_autogen as sdk


def otlp_body(spans):
    body = MessageToDict(encode_spans(spans))
    # OTLP JSON encodes Span identifiers as hex rather than protobuf JSON base64.
    for resource in body.get("resourceSpans", []):
        for scope in resource.get("scopeSpans", []):
            for span in scope.get("spans", []):
                for key in ("traceId", "spanId", "parentSpanId"):
                    if key in span:
                        span[key] = base64.b64decode(span[key]).hex()
    return body


async def scenarios():
    provider = TracerProvider()
    capture = InMemorySpanExporter()
    provider.add_span_processor(sdk.AssociationProcessor())
    provider.add_span_processor(SimpleSpanProcessor(capture))
    trace.set_tracer_provider(provider)
    insight = sdk.AutoGenTrace(provider)
    for streamed in (False, True):
        for outcome in ("success", "failure", "cancel", "cancel-task"):
            started = asyncio.Event()
            failure = ValueError("model failed")
            class Model(ReplayChatCompletionClient):
                async def create(self, *args, **kwargs):
                    started.set()
                    if outcome.startswith("cancel"):
                        pending = asyncio.create_task(asyncio.Event().wait())
                        kwargs["cancellation_token"].link_future(pending)
                        await pending
                    if outcome == "failure":
                        raise failure
                    return await super().create(*args, **kwargs)
            model = Model(["done"])
            agent = insight.agent(AssistantAgent, "worker", model_client=model)
            session = f"lifecycle-{outcome}-{'stream' if streamed else 'run'}"
            token = CancellationToken()
            async def execute():
                if streamed:
                    return [item async for item in insight.run_stream(agent, task="test", task_id=session, cancellation_token=token)]
                return await insight.run(agent, task="test", task_id=session, cancellation_token=token)
            pending = asyncio.create_task(execute())
            if outcome.startswith("cancel"):
                await started.wait()
                if outcome == "cancel-task":
                    pending.cancel()
                else:
                    token.cancel()
            try:
                await asyncio.wait_for(pending, 5)
                assert outcome == "success"
            except asyncio.CancelledError:
                assert outcome.startswith("cancel")
            except ValueError as error:
                assert outcome == "failure" and error is failure
            await model.close()
    class StreamingModel(ReplayChatCompletionClient):
        async def create_stream(self, messages, **kwargs):
            try:
                yield "first"
                pending = asyncio.create_task(asyncio.Event().wait())
                kwargs["cancellation_token"].link_future(pending)
                await pending
            finally:
                self.closed = True
    model = StreamingModel(["unused"])
    agent = insight.agent(AssistantAgent, "streamer", model_client=model, model_client_stream=True)
    parent = CancellationToken()
    async with aclosing(insight.run_stream(agent, task="test", task_id="lifecycle-close", cancellation_token=parent)) as stream:
        async for item in stream:
            if isinstance(item, ModelClientStreamingChunkEvent):
                break
    assert model.closed and not parent.is_cancelled()
    assert sdk._task.get() is None and sdk._agent.get() is None
    await model.close()
    spans = capture.get_finished_spans()
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(otlp_body(spans)))
    for span in spans:
        kind = span.attributes.get("agent.insight.span.kind")
        if kind not in ("workflow", "agent", "llm"):
            continue
        session = span.attributes["session.id"]
        cancelled = "cancel" in session or session == "lifecycle-close"
        print(session, span.status.status_code.name, dict(span.attributes))
        if kind == "workflow":
            assert span.attributes["agent.insight.trace.completed"] is True
        assert span.status.status_code.name == ("UNSET" if "success" in session else "ERROR"), session
        assert (span.attributes.get("error.type") == "CancelledError") == cancelled, session
    insight.close()
    provider.shutdown()


def sigint_case(output):
    provider = TracerProvider()
    capture = InMemorySpanExporter()
    provider.add_span_processor(sdk.AssociationProcessor())
    provider.add_span_processor(SimpleSpanProcessor(capture))
    trace.set_tracer_provider(provider)
    insight = sdk.AutoGenTrace(provider)

    class InterruptedModel(ReplayChatCompletionClient):
        async def create(self, *args, **kwargs):
            asyncio.get_running_loop().call_soon(signal.raise_signal, signal.SIGINT)
            await asyncio.Event().wait()

    async def execute():
        model = InterruptedModel(["unused"])
        try:
            agent = insight.agent(AssistantAgent, "ctrl_c_worker", model_client=model)
            await insight.run(agent, task="Ctrl+C test", task_id="lifecycle-sigint")
        finally:
            await model.close()
            insight.close()

    try:
        asyncio.run(execute())
    except KeyboardInterrupt:
        pass
    else:
        raise AssertionError("SIGINT was swallowed")
    spans = capture.get_finished_spans()
    owned = [span for span in spans if span.attributes.get("agent.insight.span.kind") in ("workflow", "agent", "llm")]
    assert {span.attributes["agent.insight.span.kind"] for span in owned} == {"workflow", "agent", "llm"}
    assert all(span.status.status_code.name == "ERROR" and span.attributes.get("error.type") == "CancelledError" for span in owned)
    Path(output).write_text(json.dumps(otlp_body(spans)))
    print("PASS: SIGINT preserves interruption and marks workflow, Agent and model")
    provider.shutdown()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--sigint":
        sigint_case(sys.argv[2])
    else:
        asyncio.run(scenarios())
