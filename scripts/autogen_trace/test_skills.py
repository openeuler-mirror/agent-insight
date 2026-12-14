"""Exercise real Skill-loader and ordinary tool events with free Replay models."""
import argparse
import asyncio
import json
from pathlib import Path
import tempfile

from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_core import FunctionCall
from autogen_core.models import CreateResult, RequestUsage
from autogen_ext.models.replay import ReplayChatCompletionClient
from google.protobuf.json_format import MessageToDict
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans
from agent_insight_autogen import AutoGenTrace, AutoGenBatchSpanProcessor, AssociationProcessor, AssistantAgent


class Capture(SpanExporter):
    def __init__(self):
        self.spans = []

    def export(self, spans):
        self.spans.extend(spans)
        return SpanExportResult.SUCCESS


async def main(output):
    capture = Capture()
    provider = TracerProvider()
    provider.add_span_processor(AssociationProcessor())
    provider.add_span_processor(AutoGenBatchSpanProcessor(capture))
    trace.set_tracer_provider(provider)
    with tempfile.TemporaryDirectory(prefix="autogen-skill-") as folder:
        root = Path(folder)
        (root / "SKILL.md").write_text("---\nname: financial-analysis\n---\nCompare verified figures; never invent missing values.")

        def load_skill(name: str, version: int = 1) -> str:
            if name != "financial-analysis":
                raise ValueError("Skill not found")
            return (root / "SKILL.md").read_text()

        def lookup(query: str) -> str:
            return "found:" + query

        info = dict(vision=False, function_calling=True, json_output=False, structured_output=False, family="unknown")
        async with AutoGenTrace(provider) as insight:
            for suffix, name in [("success", "financial-analysis"), ("failure", "missing-skill")]:
                calls = CreateResult(finish_reason="function_calls", content=[
                    FunctionCall(id="skill-1", name="load_skill", arguments=json.dumps(dict(name=name, version=1))),
                    FunctionCall(id="lookup-1", name="lookup", arguments=json.dumps(dict(query="ordinary"))),
                ], usage=RequestUsage(prompt_tokens=11, completion_tokens=3), cached=False)
                model = ReplayChatCompletionClient([calls], model_info=info)
                reviewer_model = ReplayChatCompletionClient([CreateResult(finish_reason="stop", content="reviewed",
                    usage=RequestUsage(prompt_tokens=5, completion_tokens=2), cached=False)])
                try:
                    team = RoundRobinGroupChat([
                        AssistantAgent("researcher", model_client=model, tools=[load_skill, lookup]),
                        AssistantAgent("reviewer", model_client=reviewer_model),
                    ], termination_condition=MaxMessageTermination(3))
                    await insight.run(team, task="Load the named Skill then review", task_id="autogen-skill-" + suffix)
                finally:
                    await model.close()
                    await reviewer_model.close()
    provider.force_flush()
    events = [e for s in capture.spans for e in s.events if e.name == "autogen.message"]
    assert len(events) == 4
    assert any("never invent" in str(e.attributes) for e in events)
    assert any("Skill not found" in str(e.attributes) for e in events)
    output.write_text(json.dumps(MessageToDict(encode_spans(capture.spans))))
    provider.shutdown()
    print("PASS real Skill loading, ordinary tool and failed loader; official events exported")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    asyncio.run(main(parser.parse_args().output))
