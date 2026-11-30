import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNativeCollaboration } from '../../../../packages/core/observation/application/native-collaboration';
import { traceRunStatus } from '../../../../packages/core/observation/application/observation';
import { parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/trace-service';

test('preserves imported native call evidence without treating ordinary tools as Agents', () => {
  const started = '2026-11-28T01:00:00.000Z';
  const { spans } = parseTraceImport({
    format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'root',
    executions: [
      {
        execution: { id: 'root', agentName: 'Planner', framework: 'opencode', taskId: 'ses_root', timestamp: started },
        session: { interactions: [{ role: 'assistant', timestamp: '2026-11-28T01:00:01.000Z',
          content: 'Inspect the evidence.',
          tool_calls: [
            { id: 'call-worker', function: { name: 'task' }, output: 'task_id: ses_worker' },
            { id: 'call-ordinary', function: { name: 'read' }, output: { session_id: 'not-an-agent' } },
            { id: 'call-ambiguous', function: { name: 'spawn_agent' }, output: [{ sessionId: 'one' }, { sessionId: 'two' }] },
            { id: 'call-failed', function: { name: 'task' }, state: 'failed', output: { sessionId: 'failed' } },
            { id: 'call-unlinked', function: { name: 'task' }, output: { sessionId: 'external' } },
          ] }] },
      },
      {
        execution: { id: 'worker', parentExecutionId: 'root', taskId: 'ses_worker', agentName: 'Worker', timestamp: started },
        session: { interactions: [] },
      },
    ],
  }, 'test');
  const [root, interaction, worker] = spans;
  assert.equal(interaction.startTimeUnixNano, '1795827601000000000');
  assert.equal(interaction.attributes.content, 'Inspect the evidence.');
  assert.equal(worker.attributes.taskId, 'ses_worker');
  const trace: ObservationTraceDetail = {
    id: root.traceId, traceId: root.traceId, name: root.name, rootSpanId: root.spanId, revision: 'r1',
    startedAt: started, timestamp: started, spanCount: spans.length, status: 'success',
    trace: { id: root.traceId, revision: 'r1', spanCount: spans.length, timestamp: started, status: 'success' },
    interactions: { items: [] }, spans,
  };
  const graph = buildNativeCollaboration(trace, 0, 50);
  assert.equal(graph.collaborationId, root.traceId);
  assert.deepEqual(graph.nodes.map(({ name }) => name), ['Planner', 'Worker', 'external']);
  assert.equal(graph.automaticEvents.length, 2);
  assert.equal(graph.automaticEvents[0].fromAnchor.spanId, interaction.spanId);
  assert.equal(graph.automaticEvents[0].toSessionId, worker.spanId);
  assert.equal(graph.nodes.at(-1)?.traceResolution, 'unresolved');
  const next = buildNativeCollaboration(trace, 1, 1);
  assert.deepEqual(next.automaticEvents, [graph.automaticEvents[1]]);
  assert.equal(next.nextOffset, null);
});

test('reports live, completed and failed OTLP root spans distinctly', () => {
  const span = {
    traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'live trace', startTimeUnixNano: '1000000',
  };
  const root = (extra = {}) => parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans: [{ ...span, ...extra }] }] }] })[0];
  assert.equal(traceRunStatus(root()), 'running');
  assert.equal(traceRunStatus(root({ endTimeUnixNano: '2000000' })), 'success');
  assert.equal(traceRunStatus(root({ endTimeUnixNano: '2000000', status: { code: 'STATUS_CODE_ERROR' } })), 'failed');
  assert.equal(traceRunStatus({ ...root(), attributes: { executionId: 'legacyArchive' } }), 'success');
});
