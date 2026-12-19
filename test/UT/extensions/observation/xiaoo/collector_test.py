import hashlib
import importlib.util
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, Mock, patch
from urllib.error import URLError

source = Path(__file__).resolve().parents[5] / 'extensions/observation/agent-runtimes/xiaoo/collector.py'
spec = importlib.util.spec_from_file_location('collector', source)
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class TraceCollectionTest(unittest.TestCase):
    def test_collects_native_tools_child_and_usage_in_one_trace(self):
        state = {}
        def event(kind, agent, payload, now):
            return collector.collect(state, kind, {'hooker': {'agent_id': agent}, **payload}, now, 'fixture')

        event('chat_received', 'root', {'session_id': 'session', 'message': {'blocks': [{'text': 'Find the file'}]}}, 100)
        event('llm_complete_pre', 'root', {'metadata': {'trace_id': 'native-root', 'span_id': 'request'}}, 110)
        reply = {'metadata': {'trace_id': 'native-root', 'span_id': 'first', 'parent_span_id': 'request'},
                 'response': {'message': {'usage': {'prompt_tokens': 12, 'completion_tokens': 5}}}}
        event('llm_complete_post', 'root', reply, 200)
        event('llm_complete_post', 'root', reply, 201)
        event('tool_pre', 'root', {'metadata': {'trace_id': 'native-root', 'span_id': 'before-spawn'},
            'call': {'tool_name': 'spawn_subagent', 'call_id': 'spawn-1'}}, 210)
        event('tool_post', 'root', {'metadata': {'trace_id': 'native-root', 'span_id': 'spawn'},
            'call': {'tool_name': 'spawn_subagent', 'call_id': 'spawn-1', 'input': {'description': 'Verifier'}},
            'outcome': {'type': 'success', 'output': json.dumps({'agent_id': 'child'})}}, 220)
        event('chat_received', 'child', {'session_id': 'session', 'message': {'blocks': [{'text': 'Check the file'}]}}, 230)
        for call_id, start in [('a', 240), ('b', 250)]:
            event('tool_pre', 'child', {'metadata': {'trace_id': 'native-child', 'span_id': 'pre-' + call_id},
                'call': {'tool_name': 'file_read', 'call_id': call_id}}, start)
        for call_id, end in [('b', 260), ('a', 280)]:
            event('tool_post', 'child', {'metadata': {'trace_id': 'native-child', 'span_id': 'post-' + call_id,
                'parent_span_id': 'unrelated'}, 'call': {'tool_name': 'file_read', 'call_id': call_id},
                'outcome': {'type': 'success', 'output': 'verified'}}, end)
        skill_body = 'Get status.' * 500
        event('tool_post', 'root', {'metadata': {'trace_id': 'native-root', 'span_id': 'post-skill'},
            'call': {'tool_name': 'skill', 'input': {'skill': 'order-status'}},
            'outcome': {'type': 'success', 'output': skill_body}}, 290)
        payload = event('session_state', '', {'session_id': 'session', 'state': 'idle', 'outcome': 'complete'}, 300)
        spans = payload['resourceSpans'][0]['scopeSpans'][0]['spans']
        by_name = {item['name']: item for item in spans}
        self.assertEqual([(s['name'], s['startTimeUnixNano'], s['endTimeUnixNano']) for s in spans[2:]], [
            ('chat fixture', '110', '200'), ('spawn_subagent', '210', '220'),
            ('file_read', '250', '260'), ('file_read', '240', '280'), ('skill', '290', '290'),
        ])
        self.assertIn({'key': 'agent_insight.skill.output_sha256', 'value': {
            'stringValue': hashlib.sha256(skill_body.encode()).hexdigest()}}, by_name['skill']['attributes'])
        self.assertEqual(len({item['traceId'] for item in spans}), 1)
        self.assertEqual(by_name['Verifier']['parentSpanId'], by_name['spawn_subagent']['spanId'])
        self.assertEqual(by_name['file_read']['parentSpanId'], by_name['Verifier']['spanId'])
        self.assertIn({'key': 'gen_ai.usage.input_tokens', 'value': {'intValue': '12'}}, by_name['chat fixture']['attributes'])
        self.assertEqual(state, {})
        event('chat_received', 'root', {'session_id': 'session', 'message': {'blocks': [{'text': 'Again'}]}}, 60000000300)
        event('llm_complete_pre', 'root', {'metadata': {'trace_id': 'next-run', 'span_id': 'request'}}, 60000000310)
        event('llm_complete_post', 'root', {**reply, 'metadata': {**reply['metadata'], 'trace_id': 'next-run'}}, 60000000390)
        second = event('session_state', '', {'session_id': 'session', 'state': 'idle', 'outcome': 'complete'}, 60000000400)
        follow = second['resourceSpans'][0]['scopeSpans'][0]['spans']
        self.assertEqual(follow[0]['traceId'], spans[0]['traceId'])
        self.assertTrue({s['spanId'] for s in follow}.isdisjoint(s['spanId'] for s in spans))
        if fixture := os.environ.get("COLLECTOR_TEST_OTLP_OUTPUT"):
            Path(fixture).write_text(json.dumps([second, payload, second]))

    def test_ambiguous_unidentified_event_is_skipped(self):
        state = {}
        for session in ['one', 'two']:
            collector.collect(state, 'chat_received', {'session_id': session, 'hooker': {'agent_id':'root'}}, 100, 'fixture')
        collector.collect(state, 'tool_post', {'hooker': {'agent_id':'root'}, 'metadata': {'trace_id': 'unknown', 'span_id':'sample'},
            'call': {'tool_name': 'file_read'}}, 110, 'fixture')
        self.assertIsNone(collector.collect(state, 'session_state', {'session_id':'one','state': 'idle','outcome': 'complete'}, 120, 'fixture'))

    def test_forced_close_does_not_report_success(self):
        state = {}
        collector.collect(state, 'chat_received', {'agent': 'main', 'session_id': 'session'}, 100, 'fixture')
        collector.collect(state, 'tool_post', {
            'agent': 'main', 'metadata': {'trace_id': 'native', 'span_id': 'tool'},
            'call': {'tool_name': 'file_read'},
        }, 110, 'fixture')
        payload = collector.collect(state, 'session_state', {'session_id': 'session', 'state': 'force_closed'}, 120, 'fixture')
        root = payload['resourceSpans'][0]['scopeSpans'][0]['spans'][0]
        self.assertEqual(root['status']['code'], 2)
        tool = payload['resourceSpans'][0]['scopeSpans'][0]['spans'][1]
        self.assertEqual(tool['startTimeUnixNano'], tool['endTimeUnixNano'])

    def test_retries_with_same_idempotency_key(self):
        with TemporaryDirectory() as scratch:
            queue = Path(scratch)
            request_body = b'{"resourceSpans":[]}'
            pending = queue / 'batch-one.json'
            pending.write_bytes(request_body)
            opener = Mock()
            response = MagicMock()
            response.__enter__.return_value.status = 200
            opener.open.side_effect = [URLError('offline'), response]
            with patch.object(collector, 'build_opener', return_value=opener), patch('sys.stderr'):
                collector.upload_one(queue, 'http://127.0.0.1/v1/traces', 'test-token')
                self.assertTrue(pending.exists())
                collector.upload_one(queue, 'http://127.0.0.1/v1/traces', 'test-token')
            self.assertFalse(pending.exists())
            for entry in opener.open.call_args_list:
                request = entry.args[0]
                self.assertEqual(request.get_header('Idempotency-key'), 'batch-one')
                self.assertEqual(request.data, request_body)

    def test_uses_installed_connection_or_a_complete_environment_pair(self):
        with TemporaryDirectory() as scratch:
            settings = Path(scratch) / 'connection.json'
            stored = ('https://verified.example/v1/traces', 'stored-fixture-token')
            settings.write_text(json.dumps({'endpoint': stored[0], 'token': stored[1]}))
            with patch.object(collector, 'connection_path', return_value=settings), patch.dict(os.environ, {}, clear=True):
                self.assertEqual(collector.destination(), stored)
                os.environ['AGENT_INSIGHT_OTLP_TRACES_URL'] = 'https://override.example/v1/traces'
                self.assertIsNone(collector.destination())
                os.environ['AGENT_INSIGHT_CAPTURE_TOKEN'] = 'override-fixture-token'
                self.assertEqual(collector.destination(), ('https://override.example/v1/traces', 'override-fixture-token'))
                os.environ['AGENT_INSIGHT_OTLP_TRACES_URL'] = 'http://override.example:3000/v1/traces'
                self.assertEqual(collector.destination(), ('http://override.example:3000/v1/traces', 'override-fixture-token'))
                os.environ['AGENT_INSIGHT_OTLP_TRACES_URL'] = 'ftp://override.example/v1/traces'
                self.assertIsNone(collector.destination())


if __name__ == '__main__':
    unittest.main()
