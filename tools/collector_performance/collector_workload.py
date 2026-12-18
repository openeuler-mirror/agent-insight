"""Isolated SDK workloads. Only full workers import the collector/exporter."""

import asyncio
import os
import sys
from pathlib import Path


def run(fw, arm, answer, reads, runtimes):
    full = arm == "full"
    if full:
        sys.path.insert(0, str(Path(runtimes) / fw))
    inputs = [Path(f"module_{i}.py").read_text() for i in range(reads)] or ["summarize fixture"]

    def emit(value):
        if value != answer:
            raise ValueError("wrong output")
        print(value, flush=True)

    if fw == "mcts-xgovernor":
        sys.path.insert(0, runtimes)
        from testcases_union.res import xgovernor_client as client

        client.configure(runtime_kind="pi")
        try:
            result = client.continue_input(
                client.Session("fixture"),
                "Summarize the fixture",
                conversation_id="review",
                profile_id="solver-init",
            )
            emit(result.raw_reply)
        finally:
            client.shutdown()
    elif fw in ("langchain", "langgraph"):
        from langchain_core.language_models.fake import FakeListLLM
        from langchain_core.runnables import RunnableLambda

        config = {}
        if full:
            from langfuse import Langfuse
            from langfuse.langchain import CallbackHandler
            from opentelemetry.exporter.otlp.proto.http.trace_exporter import (
                OTLPSpanExporter,
            )
            from opentelemetry.sdk.resources import Resource
            from opentelemetry.sdk.trace import TracerProvider

            provider = TracerProvider(
                resource=Resource.create({"service.name": fw, "agent_insight.framework": fw})
            )
            exporter = OTLPSpanExporter(
                endpoint=os.environ["AGENT_INSIGHT_OTLP_TRACES_URL"],
                headers={"Authorization": "Bearer " + os.environ["AGENT_INSIGHT_CAPTURE_TOKEN"]},
            )
            client = Langfuse(
                public_key="agent-insight",
                secret_key="custom-exporter",
                base_url=os.environ["AGENT_INSIGHT_PLATFORM_URL"],
                tracer_provider=provider,
                span_exporter=exporter,
            )
            config = {"callbacks": [CallbackHandler(public_key="agent-insight")]}
        model = FakeListLLM(responses=[answer])

        def summarize(text):
            return str(sum(map(ord, text)))

        if fw == "langgraph":
            from langgraph.graph import END, START, StateGraph
            from typing_extensions import TypedDict

            class State(TypedDict):
                text: str

            graph = StateGraph(State)
            graph.add_node("summarize", lambda s: {"text": summarize(s["text"])})
            graph.add_node("review", lambda s: {"text": model.invoke(s["text"])})
            graph.add_edge(START, "summarize")
            graph.add_edge("summarize", "review")
            graph.add_edge("review", END)
            worker = graph.compile()
            for text in inputs:
                value = worker.invoke({"text": text}, config=config)["text"]
        else:
            chain = RunnableLambda(summarize) | model
            for text in inputs:
                value = chain.invoke(text, config=config)
        emit(value)
        if full:
            client.flush()
    elif fw == "llamaindex":
        from llama_index.core.llms import MockLLM

        if full:
            import agent_insight_llamaindex as collector

            if not collector.instrument():
                raise RuntimeError("instrumentation failed")
        model = MockLLM()
        for text in inputs:
            model.complete(text)
        emit(model.complete(answer).text)
        if full:
            collector.flush()
            collector.shutdown()
    elif fw == "autogen":
        from autogen_agentchat.conditions import MaxMessageTermination
        from autogen_agentchat.teams import RoundRobinGroupChat
        from autogen_ext.models.replay import ReplayChatCompletionClient

        if full:
            from agent_insight_autogen import AssistantAgent, AutoGenTrace
        else:
            from autogen_agentchat.agents import AssistantAgent

        async def execute(trace=None):
            def agent(name, content):
                return AssistantAgent(name, model_client=ReplayChatCompletionClient([content]))

            for text in inputs:
                team = RoundRobinGroupChat(
                    [agent("analyst", "reviewed"), agent("reviewer", answer)],
                    termination_condition=MaxMessageTermination(3),
                )
                result = await (trace.run(team, task=text) if trace else team.run(task=text))
            emit(result.messages[-1].content)

        async def main():
            if full:
                async with AutoGenTrace.from_env() as trace:
                    await execute(trace)
            else:
                await execute()

        asyncio.run(main())
    else:
        raise ValueError("Unsupported SDK")


def replay():
    """Exercise collectors with fixture callbacks. Never count these as framework runs."""
    env = os.environ
    fw = env["BENCH_FRAMEWORK"]
    answer = env["BENCH_ID"]
    full = env["BENCH_VARIANT"] == "full"
    prompts = [Path(f"module_{i}.py").read_text() for i in range(int(env["BENCH_READS"]))] or [
        "Inspect the fixture"
    ]
    turns = [(str(i), text, answer) for i, text in enumerate(prompts)]
    if full:
        sys.path.insert(0, env["BENCH_RUNTIME"])
        if fw == "hermes":
            sys.path.insert(0, str(Path(env["HERMES_HOME"]) / "plugins"))
            import agent_insight_hermes as plugin

            class Context:
                def register_hook(self, name, callback):
                    setattr(self, name, callback)

            ctx = Context()
            plugin.register(ctx)
            for turn, prompt, output in turns:
                ctx.pre_llm_call(session_id=answer, turn_id=turn, model="fixture", user_message=prompt)
                ctx.post_llm_call(session_id=answer, turn_id=turn, assistant_response=output)
            ctx.on_session_end(session_id=answer)
            plugin._close()
        elif fw == "qwenpaw":
            import qwenpaw_insight as plugin

            c = plugin.setup(register_in_qwenpaw=False)
            c.start_agent(session_id=answer, query=prompts[0])
            for _, prompt, output in turns:
                span = c.start_llm(session_id=answer, model="fixture", input=prompt)
                c.finish_llm(span, output=output)
            c.finish_agent_for_session(answer, output=answer)
            plugin.teardown()
        elif fw == "xiaoo":
            import collector

            dest = (env["AGENT_INSIGHT_OTLP_TRACES_URL"], env["AGENT_INSIGHT_CAPTURE_TOKEN"])
            for turn, prompt, output in turns:
                data = {"session_id": answer + "-" + turn, "agent_id": "tester"}
                collector.record("chat_received", dict(data, message={"blocks": [{"text": prompt}]}), *dest)
                metadata = {"trace_id": data["session_id"], "span_id": "request"}
                collector.record("llm_complete_pre", dict(data, metadata=metadata), *dest)
                metadata.update(span_id="response", parent_span_id="request")
                collector.record(
                    "llm_complete_post",
                    dict(
                        data,
                        metadata=metadata,
                        response={"message": {"text": output, "stop_reason": "end_turn"}},
                    ),
                    *dest,
                )
                collector.record("session_state", dict(data, state="idle", outcome="success"), *dest)
        elif fw == "jiuwen":
            sys.path.insert(0, str(Path(env["EXTENSION_DIRS"]) / "agent-insight-observability"))
            import extension
            from opentelemetry.exporter.otlp.proto.http.trace_exporter import (
                OTLPSpanExporter,
            )
            from opentelemetry.sdk.resources import Resource
            from opentelemetry.sdk.trace import TracerProvider
            from opentelemetry.sdk.trace.export import SimpleSpanProcessor

            config = extension._resolve_settings()
            traces = extension._SessionTraces("fixture")

            class Projected(OTLPSpanExporter):
                def export(self, spans):
                    return super().export(traces.project(spans))

            with extension._exporter_headers(config):
                exporter = Projected(endpoint=config["endpoint"])
            provider = TracerProvider(resource=Resource.create({"service.name": config["service_name"]}))
            provider.add_span_processor(SimpleSpanProcessor(exporter))
            t = provider.get_tracer("fixture")
            for _, prompt, output in turns:
                with t.start_as_current_span(
                    "agent.run",
                    attributes={
                        "gen_ai.conversation.id": answer,
                        "openjiuwen.trace.root": True,
                        "openjiuwen.trajectory.record.kind": "turn",
                        "openjiuwen.execution.subject.kind": "main_agent",
                        "input": prompt,
                        "output": output,
                    },
                ) as span:
                    traces.start(span)
            provider.shutdown()
        else:
            raise ValueError("missing replay")
    print(turns[-1][-1], flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "replay":
        replay()
    else:
        run(*sys.argv[1:4], int(sys.argv[4]), sys.argv[5])
