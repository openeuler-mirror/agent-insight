import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentManagementReader } from '../../../../packages/core/evaluation/application/experiment-management';
import { createQualityInsightMock } from '../../../../packages/core/evaluation/adapters/quality-insight-mock';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/trace-service';

const context = { projectId: 'p', workspaceId: 'w', principalId: 'user', requestId: 'r' };
const time = new Date('2026-01-01T01:00:00.000Z').toISOString();
const traceId = 'a'.repeat(32);
const revision = 'b'.repeat(64);
const spanId = 'c'.repeat(16);
const trace = { id: traceId, traceId, revision, spanCount: 1, name: 'Agent execution', agentName: 'local-agent',
  status: 'success' as const, timestamp: time, startedAt: time, rootSpanId: spanId };
const detail: ObservationTraceDetail = { ...trace, trace, interactions: { items: [] }, spans: [{
  name: 'root', startTimeUnixNano: '0', endTimeUnixNano: '3000000', spanId, traceId,
  attributes: { input: 'task input', output: 'observed output', 'skill.name': 'sample-skill', 'gen_ai.usage.total_tokens': 42 },
}] };

test('ordinary experiment case inspection keeps the selected Trace revision and score', async () => {
  const dataset = { id: 'dataset', revision: '1', digest: 'sha256:fixture' };
  const id = 'f'.repeat(32);
  const caseId = 'case-1';
  const reader = createExperimentManagementReader({
    datasets: { async get(_context, datasetId, expected) {
      assert.equal(datasetId, dataset.id);
      assert.equal(expected, dataset.revision);
      return { ...dataset, name: 'Pinned dataset', description: '', targetAgent: '', targetSkill: '', tags: [], fields: [],
        cases: [{ id: caseId, input: 'sample', expectedOutput: 'the reference', evaluationFocus: '', tags: [], trajectory: '', values: {} }],
        datasetKind: 'ideal_output', createdAt: time, updatedAt: time, caseCount: 1 };
    } },
    experiments: { async report(_context, experimentId) {
      const evaluator = { key: 'exact-match', version: '1.0.0' };
      return { experiment: { id: experimentId, name: 'Report', createdAt: time, state: 'completed',
        plan: { mode: 'score_only', dataset, evaluators: [evaluator], evidence: [{ caseId, traceId, revision, spanId }] } },
        results: [{ caseId, evaluator, traceId, status: 'scored', score: 0, minimum: 0, maximum: 100 }] };
    } },
    async readTrace(receiver, name) { assert.deepEqual(receiver, context); assert.equal(name, traceId); return detail; },
  });
  const management = await reader.readCases(context, id, caseId);
  assert.equal(management.cases[0].actualOutput, 'observed output');
  assert.equal(management.cases[0].expectedOutput, 'the reference');
  assert.equal(management.results[0].score, 0);
  assert.equal(management.results[0].humanScore, null);
  await assert.rejects(reader.readCases(context, id, 'unknown'), { name: 'ApplicationError' });
});

test('quality insight options, report and paged result share the authorized Trace filters', async () => {
  const now = new Date('2026-01-01T09:00:00.000Z').getTime();
  const service = createQualityInsightMock({
    now: () => now,
    async listTraces(receiver) { assert.deepEqual(receiver, context); return { items: [trace] }; },
    async readTrace(receiver, name) { assert.deepEqual(receiver, context); assert.equal(name, traceId); return detail; },
  });
  const options = await service.options(context);
  assert.equal(options.agents[0].traceCount, 1);
  assert.deepEqual(options.skills, ['sample-skill']);
  const { records, total } = await service.executions(context, { agent: 'local-agent', skill: 'sample-skill',
    from: time, to: new Date(now).toISOString(), page: 1, pageSize: 10 });
  assert.equal(total, 1);
  assert.equal(records[0].traceId, traceId);
  assert.equal(records[0].tokens, 42);
  assert.equal(records[0].latency, 3);
  const report = await service.report(context, { agent: 'local-agent', window: '1d' });
  assert.equal(report.meta.n, 1);
  assert.equal(report.trend.buckets[0].n_traces, 1);
  const empty = await service.report(context, { agent: 'other', window: '1d' });
  assert.equal(empty.meta.empty, true);
});
