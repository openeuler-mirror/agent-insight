"""Compare original and facade AgentChat executions, including repeated wrapping."""
import asyncio
import json
import logging
from importlib.metadata import version
from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_core.models import CreateResult, RequestUsage
from autogen_core import FunctionCall
from autogen_ext.models.replay import ReplayChatCompletionClient
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter, SpanExportResult
from agent_insight_autogen import AutoGenTrace, AssociationProcessor, ObservedAgent, ObservedModel, create_assistant_agent, encode
from autogen_agentchat.agents import AssistantAgent

class Capture(SpanExporter):

    def __init__(self):
        self.spans = []

    def export(self, spans):
        self.spans.extend(spans)
        return SpanExportResult.SUCCESS

class CountingReplay(ReplayChatCompletionClient):

    def __init__(self, responses):
        super().__init__(responses, model_info={'vision': False, 'function_calling': True, 'json_output': False, 'structured_output': False, 'family': 'unknown'})
        self.close_calls = 0
        self.returned = []
        self.stream_inputs = []

    async def create(self, *args, **kwargs):
        result = await super().create(*args, **kwargs)
        self.returned.append(result)
        return result

    async def create_stream(self, messages, **kwargs):
        self.stream_inputs.append(json.loads(encode(messages)))
        async for result in super().create_stream(messages, **kwargs):
            if isinstance(result, CreateResult):
                self.returned.append(result)
            yield result

    async def close(self):
        self.close_calls += 1
        await super().close()

def lookup(query: str) -> str:
    if query == 'fail':
        raise ValueError('intentional tool failure')
    return 'found:' + query

def attrs(span):
    return dict(span.attributes or {})

def fingerprint(result):
    return json.loads(encode([{'type': type(m).__name__, 'source': m.source, 'content': m.content, 'usage': m.models_usage} for m in result.messages]))

async def run_case(insight, capture, mode, fail):
    request = CreateResult(finish_reason='function_calls', content=[FunctionCall(id='call-1', name='lookup', arguments=json.dumps({'query': 'fail' if fail else 'Trace'}))], usage=RequestUsage(prompt_tokens=11, completion_tokens=3), cached=False)
    client = CountingReplay([request, 'reviewed'])
    options = {'tools': [lookup], 'system_message': 'MODEL_ONLY_SYSTEM_CONTEXT'}
    if mode == 'original':
        a = AssistantAgent('researcher', client, **options)
        b = AssistantAgent('reviewer', model_client=client)
    elif mode == 'factory':
        a = insight.agent(AssistantAgent, 'researcher', model_client=client, **options)
        b = insight.agent(AssistantAgent, 'reviewer', model_client=client)
    elif mode == 'import':
        a = create_assistant_agent('researcher', client, **options)
        b = create_assistant_agent(name='reviewer', model_client=client)
    else:
        a = ObservedAgent(insight.agent(AssistantAgent, 'researcher', model_client=client, **options))
        b = insight.agent(AssistantAgent, 'reviewer', model_client=client)
    team = RoundRobinGroupChat([a, b], termination_condition=MaxMessageTermination(3))
    task_id = f'{mode}-{fail}'
    result = await team.run(task='Research Trace') if mode == 'original' else await insight.run(team, task='Research Trace', task_id=task_id)
    await a.close()
    await b.close()
    assert client.close_calls == 0, 'Agent tracing took ownership of a shared client'
    owned = [s for s in capture.spans if attrs(s).get('session.id') == task_id]
    inputs = [json.loads(encode(c['messages'])) for c in client.create_calls]
    assert len(inputs) == 2
    if mode != 'original':
        llms = [s for s in owned if attrs(s).get('agent.insight.span.kind') == 'llm']
        agents = [s for s in owned if attrs(s).get('agent.insight.span.kind') == 'agent']
        assert len(llms) == 2, (mode, len(llms))
        assert len(agents) == 2, (mode, len(agents))
        actual = sorted((json.loads(attrs(s)['input.value']) for s in llms), key=str)
        assert actual == sorted(inputs, key=str), 'Only Agent messages were captured instead of real model inputs'
        assert any(('MODEL_ONLY_SYSTEM_CONTEXT' in attrs(s)['input.value'] for s in llms))
        assert sorted((json.loads(attrs(s)['output.value']) for s in llms), key=str) == sorted((json.loads(encode(r.content)) for r in client.returned), key=str)
        assert sum((attrs(s)['gen_ai.usage.input_tokens'] for s in llms)) == sum((r.usage.prompt_tokens for r in client.returned))
        assert sum((attrs(s)['gen_ai.usage.output_tokens'] for s in llms)) == sum((r.usage.completion_tokens for r in client.returned))
        events = [json.loads(dict(e.attributes)['data']) for s in agents for e in s.events if e.name == 'autogen.message']
        requests = [e for e in events if e['type'] == 'ToolCallRequestEvent']
        results = [e for e in events if e['type'] == 'ToolCallExecutionEvent']
        assert len(requests) == len(results) == 1
        assert json.loads(requests[0]['content'][0]['arguments'])['query'] == ('fail' if fail else 'Trace')
        assert results[0]['content'][0]['call_id'] == 'call-1'
        assert results[0]['content'][0]['is_error'] == fail
        assert ('intentional tool failure' if fail else 'found:Trace') in results[0]['content'][0]['content']
        assert {attrs(s)['autogen.agent.run_id'] for s in llms} == {attrs(s)['autogen.agent.run_id'] for s in agents}
    await client.close()
    assert client.close_calls == 1
    return (fingerprint(result), inputs)

async def lifecycle(insight, capture):
    for mode in ('factory',):
        cls = AssistantAgent
        client = CountingReplay(['streamed response'])
        agent = insight.agent(cls, 'streamer', model_client=client, model_client_stream=True)
        result = None
        async for item in insight.run_stream(agent, task='Stream', task_id='stream-' + mode):
            if hasattr(item, 'messages'):
                result = item
        assert result.messages[-1].content == 'streamed response'
        span = next((s for s in capture.spans if attrs(s).get('session.id') == 'stream-' + mode and attrs(s).get('agent.insight.span.kind') == 'llm'))
        assert json.loads(attrs(span)['input.value']) == client.stream_inputs[0]
        started = asyncio.Event()

        class Slow(CountingReplay):

            async def create(self, *args, **kwargs):
                started.set()
                await asyncio.sleep(60)
        client = Slow(['unused'])
        agent = insight.agent(cls, 'slow', model_client=client) if mode == 'factory' else cls('slow', model_client=client)
        pending = asyncio.create_task(insight.run(agent, task='Cancel', task_id='cancel-' + mode))
        await started.wait()
        pending.cancel()
        try:
            await pending
        except asyncio.CancelledError:
            pass
        else:
            raise AssertionError('Cancellation swallowed')
        owned = [s for s in capture.spans if attrs(s).get('session.id') == 'cancel-' + mode and attrs(s).get('agent.insight.span.kind') in ('agent', 'llm', 'workflow')]
        assert len(owned) == 3
        assert all('autogen.status' not in attrs(s) for s in owned)
        root = next(s for s in owned if attrs(s).get('agent.insight.span.kind') == 'workflow')
        assert root.status.status_code.name == 'ERROR'
        assert attrs(root)['error.type'] == 'CancelledError'
        assert client.close_calls == 0

        class Failing(CountingReplay):

            async def create(self, *args, **kwargs):
                raise ValueError('model error')
        client = Failing(['unused'])
        agent = insight.agent(cls, 'failing', model_client=client) if mode == 'factory' else cls('failing', model_client=client)
        try:
            await insight.run(agent, task='Failure', task_id='failure-' + mode)
        except ValueError as exc:
            assert str(exc) == 'model error'
        else:
            raise AssertionError('Model exception was swallowed')
        failed = [s for s in capture.spans if attrs(s).get('session.id') == 'failure-' + mode and attrs(s).get('agent.insight.span.kind') in ('agent', 'llm', 'workflow')]
        assert len(failed) == 3
        assert all(('autogen.status' not in attrs(s) and s.status.status_code.name == 'ERROR' for s in failed))

async def nested_agents(insight, capture):
    from contextlib import aclosing
    from autogen_agentchat.agents import BaseChatAgent

    class Delegating(BaseChatAgent):

        def __init__(self, name, child):
            super().__init__(name, 'Delegate through the public Agent interface')
            self.child = child

        @property
        def produced_message_types(self):
            return self.child.produced_message_types

        async def on_messages(self, messages, cancellation_token):
            return await self.child.on_messages(messages, cancellation_token)

        async def on_messages_stream(self, messages, cancellation_token):
            async with aclosing(self.child.on_messages_stream(messages, cancellation_token)) as stream:
                async for item in stream:
                    yield item

        async def on_reset(self, cancellation_token):
            await self.child.on_reset(cancellation_token)
    for same_name in (False, True):
        client = CountingReplay(['nested reply'])
        child = insight.agent(AssistantAgent, 'outer' if same_name else 'inner', model_client=client)
        agent = insight.agent(Delegating, 'outer', child)
        task_id = 'nested-same' if same_name else 'nested-distinct'
        result = await insight.run(agent, task='delegate', task_id=task_id)
        assert result.messages[-1].content == 'nested reply'
        agents = [s for s in capture.spans if attrs(s).get('session.id') == task_id and attrs(s).get('agent.insight.span.kind') == 'agent']
        assert len(agents) == 2, [(s.name, attrs(s)) for s in agents]
        outer = next((s for s in agents if not attrs(s).get('autogen.agent.parent_run_id')))
        inner = next((s for s in agents if attrs(s).get('autogen.agent.parent_run_id')))
        assert attrs(inner)['autogen.agent.parent_run_id'] == attrs(outer)['autogen.agent.run_id']
        assert outer.get_span_context().span_id == inner.parent.span_id
        model = next((s for s in capture.spans if attrs(s).get('session.id') == task_id and attrs(s).get('agent.insight.span.kind') == 'llm'))
        assert attrs(model)['autogen.agent.run_id'] == attrs(inner)['autogen.agent.run_id']
        assert model.parent.span_id == inner.get_span_context().span_id
        await client.close()

async def nested_tasks(insight, capture):
    inner_model = CountingReplay(['inner reply'])
    inner = insight.agent(AssistantAgent, 'inner_task_agent', model_client=inner_model)

    async def delegate() -> str:
        result = await insight.run(inner, task='inner task', task_id='nested-inner-task')
        return result.messages[-1].content
    request = CreateResult(finish_reason='function_calls', content=[FunctionCall(id='nested-task-call', name='delegate', arguments='{}')], usage=RequestUsage(prompt_tokens=3, completion_tokens=2), cached=False)
    outer_model = CountingReplay([request])
    outer = insight.agent(AssistantAgent, 'outer_task_agent', model_client=outer_model, tools=[delegate])
    await insight.run(outer, task='outer task', task_id='nested-outer-task')
    inner_spans = [s for s in capture.spans if attrs(s).get('session.id') == 'nested-inner-task']
    root = next((s for s in inner_spans if attrs(s).get('agent.insight.span.kind') == 'workflow'))
    agent = next((s for s in inner_spans if attrs(s).get('agent.insight.span.kind') == 'agent'))
    assert not attrs(root).get('autogen.agent.run_id'), 'Inner task inherited outer Agent identity'
    assert not attrs(agent).get('autogen.agent.parent_run_id'), 'Inner task inherited cross-task parent'
    assert all((attrs(s).get('autogen.agent.run_id') == attrs(agent)['autogen.agent.run_id'] for s in inner_spans if attrs(s).get('agent.insight.span.kind') == 'llm'))
    outer_span = next((s for s in capture.spans if attrs(s).get('session.id') == 'nested-outer-task' and attrs(s).get('agent.insight.span.kind') == 'agent'))
    assert len([e for e in outer_span.events if e.name == 'autogen.message']) == 2
    await inner_model.close()
    await outer_model.close()

async def main(insight, capture):
    await nested_tasks(insight, capture)
    await nested_agents(insight, capture)
    for fail in (False, True):
        baseline = await run_case(insight, capture, 'original', fail)
        for mode in ('factory', 'import', 'double-wrapper'):
            assert await run_case(insight, capture, mode, fail) == baseline, mode
    await asyncio.gather(run_case(insight, capture, 'concurrentA', False), run_case(insight, capture, 'concurrentB', True))
    await lifecycle(insight, capture)
    shared = CountingReplay(['one', 'two'])
    teams = [RoundRobinGroupChat([insight.agent(AssistantAgent, 'shared', model_client=shared)], termination_condition=MaxMessageTermination(2)) for _ in range(2)]
    outputs = await asyncio.gather(*(insight.run(team, task=f'task-{i}', task_id=f'shared-parallel-{i}') for i, team in enumerate(teams)))
    assert {r.messages[-1].content for r in outputs} == {'one', 'two'}
    for i in range(2):
        own = [s for s in capture.spans if attrs(s).get('session.id') == f'shared-parallel-{i}' and attrs(s).get('agent.insight.span.kind') == 'llm']
        assert len(own) == 1
        assert f'task-{i}' in attrs(own[0])['input.value']
    assert shared.close_calls == 0
    await shared.close()
    client = CountingReplay([f'reply-{i}' for i in range(20)])
    agents = [insight.agent(AssistantAgent, f'agent_{i}', model_client=client) for i in range(20)]
    team = RoundRobinGroupChat(agents, termination_condition=MaxMessageTermination(21))
    result = await insight.run(team, task='Twenty agents', task_id='twenty-agents')
    assert result.messages[-1].content == 'reply-19'
    owned = [s for s in capture.spans if attrs(s).get('session.id') == 'twenty-agents']
    assert len([s for s in owned if attrs(s).get('agent.insight.span.kind') == 'agent']) == 20
    assert len([s for s in owned if attrs(s).get('agent.insight.span.kind') == 'llm']) == 20
    assert len(client.create_calls) == 20
    for agent in agents:
        await agent.close()
    assert client.close_calls == 0
    await client.close()
    assert client.close_calls == 1
    agent = insight.agent(AssistantAgent, 'stateful', model_client=ReplayChatCompletionClient(['hello']))
    await insight.run(agent, task='Hello', task_id='stateful')
    state = await agent.save_state()
    await agent.load_state(state)
    config = agent.dump_component()
    assert config.provider == 'autogen_agentchat.agents.AssistantAgent'
    restored = AssistantAgent.load_component(config)
    assert isinstance(restored, AssistantAgent)
    assert await restored.save_state() != state, 'Component config unexpectedly copied live state'
    await restored.load_state(state)
    assert await restored.save_state() == state
if __name__ == '__main__':
    provider = TracerProvider()
    capture = Capture()
    provider.add_span_processor(AssociationProcessor())
    provider.add_span_processor(SimpleSpanProcessor(capture))
    trace.set_tracer_provider(provider)
    insight = AutoGenTrace(provider)
    async_errors = []
    telemetry_errors = []

    class TelemetryHandler(logging.Handler):

        def emit(self, record):
            telemetry_errors.append(record.getMessage())
    for name in ('opentelemetry.context', 'opentelemetry.sdk.trace'):
        logging.getLogger(name).addHandler(TelemetryHandler())

    async def checked():
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(lambda loop, context: async_errors.append(context))
        await main(insight, capture)
        await loop.shutdown_asyncgens()
        await asyncio.sleep(0)
        assert not async_errors, async_errors
    asyncio.run(checked())
    insight.close()
    provider.shutdown()
    assert not telemetry_errors, telemetry_errors
    print(version('autogen-agentchat'), 'PASS: original=factory, complete model/tool data, shared client ownership, repeated wrapping, concurrency, streaming, cancellation, state/config')
