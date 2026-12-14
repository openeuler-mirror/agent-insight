"""Real AgentChat and local OTLP HTTP tests for the simplified entry point."""
import asyncio
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.metadata import version
from unittest.mock import patch

from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_agentchat.teams import RoundRobinGroupChat
from autogen_core import FunctionCall
from autogen_core.models import CreateResult, RequestUsage
from autogen_ext.models.replay import ReplayChatCompletionClient
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

from agent_insight_autogen import AutoGenTrace, ObservedModel, _settings


class ConfigurationTests(unittest.TestCase):
    def test_env_precedence_and_validation(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            path = Path(directory) / '.env'
            path.write_text('OTHER_SETTING="ignored\nAGENT_INSIGHT_URL="http://localhost:3000/prefix/"\nAGENT_INSIGHT_API_KEY=local-key\n', encoding='utf-8')
            self.assertEqual(_settings(path), ('http://localhost:3000/prefix/api/ingest/otel/v1/traces', 'local-key'))
            os.environ['AGENT_INSIGHT_API_KEY'] = 'environment-key'
            self.assertEqual(_settings(path)[1], 'environment-key')
            os.environ['AGENT_INSIGHT_TRACE_ENDPOINT'] = 'https://example.invalid/custom'
            self.assertEqual(_settings(path)[0], 'https://example.invalid/custom')
            os.environ['AGENT_INSIGHT_TRACE_ENDPOINT'] = 'file:///tmp/not-http'
            with self.assertRaises(ValueError):
                _settings(path)
            os.environ.clear()
            with self.assertRaises(ValueError):
                _settings(None)


def lookup(query: str) -> str:
    if query == 'fail':
        raise ValueError('intentional tool failure')
    return 'found:' + query


async def team_run(insight, task_id, fail=False):
    request = CreateResult(finish_reason='function_calls', content=[FunctionCall(id='call-1', name='lookup', arguments=json.dumps({'query': 'fail' if fail else 'Trace'}))], usage=RequestUsage(prompt_tokens=11, completion_tokens=3), cached=False)
    model = ReplayChatCompletionClient([request], model_info={'vision': False, 'function_calling': True, 'json_output': False, 'structured_output': False, 'family': 'unknown'})
    researcher = insight.agent(AssistantAgent, 'researcher', model_client=model, tools=[lookup])
    reviewer = insight.agent(AssistantAgent, 'reviewer', model_client=ReplayChatCompletionClient(['reviewed']))
    team = RoundRobinGroupChat([researcher, reviewer], termination_condition=MaxMessageTermination(3))
    result = await insight.run(team, task='Research Trace', task_id=task_id)
    assert result.messages[-1].content == 'reviewed'


async def scenarios(insight):
    await asyncio.gather(team_run(insight, 'simple-normal'), team_run(insight, 'simple-failure', True))
    client = ObservedModel(ReplayChatCompletionClient(['streamed']), 'already-observed')
    agent = insight.agent(AssistantAgent, 'streamer', model_client=client, model_client_stream=True)
    result = []
    async for item in insight.run_stream(agent, task='Stream', task_id='simple-stream'):
        result.append(item)
    assert result[-1].messages[-1].content == 'streamed'

    started = asyncio.Event()
    class SlowModel(ReplayChatCompletionClient):
        async def create(self, *args, **kwargs):
            started.set()
            await asyncio.sleep(60)
    slow = insight.agent(AssistantAgent, 'slow', model_client=SlowModel(['unused']))
    pending = asyncio.create_task(insight.run(slow, task='Cancel', task_id='simple-cancel'))
    await started.wait()
    pending.cancel()
    try:
        await pending
    except asyncio.CancelledError:
        pass
    else:
        raise AssertionError('Cancellation was swallowed')

    class Broken:
        async def run(self, **kwargs):
            raise ValueError('business error')
    with patch.object(insight.provider, 'force_flush', side_effect=RuntimeError('export failure')):
        try:
            await insight.run(Broken(), task='Failure', task_id='simple-business-error')
        except ValueError as exc:
            assert str(exc) == 'business error'
        else:
            raise AssertionError('Business exception was swallowed')


def integration():
    batches = []
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            assert self.path == '/api/ingest/otel/v1/traces'
            assert self.headers['x-witty-api-key'] == 'local-test-key'
            body = ExportTraceServiceRequest()
            body.ParseFromString(self.rfile.read(int(self.headers['Content-Length'])))
            batches.append(body)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{}')
        def log_message(self, *args):
            pass
    server = HTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {}, clear=True):
            path = Path(directory) / '.env'
            path.write_text(f'AGENT_INSIGHT_URL=http://127.0.0.1:{server.server_port}\nAGENT_INSIGHT_API_KEY=local-test-key\n')
            with AutoGenTrace.from_env(path) as insight:
                second = AutoGenTrace.from_env(path)
                assert second.provider is insight.provider
                second.close()
                with patch.dict(os.environ, {'AGENT_INSIGHT_API_KEY': 'different-key'}):
                    try:
                        AutoGenTrace.from_env(path)
                    except ValueError:
                        pass
                    else:
                        raise AssertionError('Conflicting configuration accepted')
                asyncio.run(scenarios(insight))
            insight.close()
            try:
                AutoGenTrace.from_env(path)
            except RuntimeError:
                pass
            else:
                raise AssertionError('Shut-down provider was reused')
            try:
                insight.agent(AssistantAgent, 'closed')
            except RuntimeError:
                pass
            else:
                raise AssertionError('Closed facade accepted work')
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    spans = [s for batch in batches for r in batch.resource_spans for scope in r.scope_spans for s in scope.spans]
    def attrs(span):
        return {a.key: a.value.string_value or a.value.bool_value for a in span.attributes}
    for task in ['simple-normal', 'simple-failure', 'simple-stream', 'simple-cancel']:
        owned = [s for s in spans if attrs(s).get('session.id') == task]
        roots = [s for s in owned if attrs(s).get('agent.insight.span.kind') == 'workflow']
        assert len(roots) == 1, task
        assert attrs(roots[0])['agent.insight.trace.completed'] is True
        llms = [s for s in owned if attrs(s).get('agent.insight.span.kind') == 'llm']
        assert len(llms) == (2 if task in ('simple-normal', 'simple-failure') else 1), task
        assert all(attrs(s).get('autogen.agent.run_id', '').startswith(task + '/agent/') for s in llms)
        if task == 'simple-cancel':
            assert 'autogen.status' not in attrs(roots[0]) and roots[0].status.code == 2
            assert attrs(roots[0])['error.type'] == 'CancelledError'
        else:
            expected = 'streamed' if task == 'simple-stream' else 'reviewed'
            assert json.loads(attrs(roots[0])['output.value'])['content'] == expected
        messages = [json.loads(a.value.string_value) for s in owned for e in s.events if e.name == 'autogen.message' for a in e.attributes if a.key == 'data']
        results = [m for m in messages if m.get('type') == 'ToolCallExecutionEvent']
        if task in ('simple-normal', 'simple-failure'):
            assert len(results) == 1
            assert results[0]['content'][0]['is_error'] == (task == 'simple-failure')
    assert len({(s.trace_id, s.span_id) for s in spans}) == len(spans), 'Duplicate exports'
    print(version('autogen-agentchat'), 'PASS: .env, HTTP export, concurrent teams, tools, streaming, cancellation, exception isolation, idempotent setup')


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(ConfigurationTests)
    if not unittest.TextTestRunner().run(suite).wasSuccessful():
        raise SystemExit(1)
    integration()
