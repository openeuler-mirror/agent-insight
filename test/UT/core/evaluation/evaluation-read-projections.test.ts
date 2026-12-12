import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentManagementReader } from '../../../../packages/core/evaluation/application/experiment-management';
import type { CaseResult } from '../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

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

test('case inspection reads the checkpointed output and recovers legacy exact-match output', async () => {
  const dataset = { id: 'dataset', revision: '2', digest: 'sha256:fixture' };
  const caseId = 'case-1';
  const evaluator = { key: 'preset-text-exact-match', version: '1.0.0' };
  const receipt = { caseId, evaluator, status: 'scored', score: 100, minimum: 0, maximum: 100,
    evidence: { metric: 'Exact Match', rawOutput: 'legacy output' } } satisfies CaseResult;
  let result: CaseResult = receipt;
  const reader = createExperimentManagementReader({
    datasets: { async get() {
      return { ...dataset, name: 'Pinned dataset', description: '', targetAgent: '', targetSkill: '', tags: [], fields: [],
        cases: [{ id: caseId, input: 'sample', expectedOutput: 'v2 reference', evaluationFocus: '', tags: [], trajectory: '', values: {} }],
        datasetKind: 'ideal_output', createdAt: time, updatedAt: time, caseCount: 1 };
    } },
    experiments: { async report(_context, id) {
      return { experiment: { id, name: 'Report', createdAt: time, state: 'completed',
        plan: { mode: 'execute_then_score', executionTarget: 'opencode', dataset, evaluators: [result.evaluator] } },
        results: [result] };
    } },
    async readTrace() {
      return { ...detail, spans: [...detail.spans, { ...detail.spans[0], spanId: 'd'.repeat(16), parentSpanId: spanId,
        attributes: { role: 'assistant', content: 'late child output' } }] };
    },
  });
  const id = 'f'.repeat(32);
  assert.equal((await reader.readCases(context, id, caseId)).cases[0].actualOutput, 'legacy output');
  result = { ...receipt, actualOutput: 'saved execution output' };
  const [row] = (await reader.readCases(context, id, caseId)).cases;
  assert.equal(row.actualOutput, 'saved execution output');
  assert.equal(row.expectedOutput, 'v2 reference');
  result = { ...receipt, evaluator: { key: 'custom-evaluator', version: '1.0.0' } };
  assert.equal((await reader.readCases(context, id, caseId)).cases[0].actualOutput, undefined);
  result = { ...result, traceId };
  const [archived] = (await reader.readCases(context, id, caseId)).cases;
  assert.equal(archived.actualOutput, 'observed output');
  assert.equal(archived.traceRevision, revision);
});
