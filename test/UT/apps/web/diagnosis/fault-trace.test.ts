import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFaultTrace } from '../../../../../apps/web/src/lib/api/fault-trace';

test('builds ordered Trace nodes for diagnosis from the new execution-session response', () => {
  const trace = buildFaultTrace([
    { id: 'tool', name: 'Read', kind: 'execute_tool', parentSpanId: 'root', startTimeUnixNano: '4200000',
      endTimeUnixNano: '5700000', attributes: { 'otel.status_code': 'ERROR' } },
    { id: 'root', name: 'Claude', kind: 'invoke_agent', startTimeUnixNano: '500000', endTimeUnixNano: '6000000' },
    { id: 'message', kind: 'user', parentSpanId: 'missing', startTimeUnixNano: '1500000' },
  ]);
  const root = trace.nodes[0];
  const tool = trace.byId.get('tool')!;
  assert.deepEqual(trace.nodes.map(node => node.id), ['root', 'message', 'tool']);
  assert.equal(root.kind, 'agent');
  assert.equal(tool.kind, 'tool');
  assert.equal(tool.durationMs, 1.5);
  assert.equal(tool.failed, true);
  assert.deepEqual(trace.children.get('root')?.map(node => node.id), ['tool']);
  assert.deepEqual(trace.roots.map(node => node.id), ['root', 'message']);
  assert.deepEqual([...trace.stepById], [['root', 1], ['tool', 2], ['message', 3]]);
});

test('renders good Trace nodes when optional timing or metadata is absent', () => {
  const trace = buildFaultTrace([{ id: 'one', startTimeUnixNano: 'invalid', attributes: 'bad' }, { name: 'no id' }]);
  assert.deepEqual(trace.roots.map(node => [node.id, node.durationMs]), [['one', undefined]]);
});

test('preserves the legacy diagnosis node accordion fields from recorded OTLP evidence', () => {
  const { nodes } = buildFaultTrace([{
    id: 'load', name: 'skill', kind: 'execute_tool', startTimeUnixNano: '5000000', endTimeUnixNano: '9000000',
    attributes: {
      'agent.framework': 'opencode', 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill',
      'gen_ai.tool.call.arguments': '{"id":"trace-preview-check"}', 'gen_ai.tool.call.result': 'Recorded skill content',
      'gen_ai.usage.input_tokens': 12, 'gen_ai.usage.output_tokens': 6,
      'tool.status': 'error', 'error.message': 'The recorded failure',
    },
  }]);
  assert.equal(nodes[0].kind, 'skill');
  assert.equal(nodes[0].name, 'trace-preview-check');
  assert.equal(nodes[0].failed, true);
  assert.equal(nodes[0].durationMs, 4);
  assert.equal(nodes[0].input, '{"id":"trace-preview-check"}');
  assert.equal(nodes[0].output, 'Recorded skill content');
  assert.equal(nodes[0].reason, 'The recorded failure');
  assert.equal(nodes[0].usage?.total, 18);
});
