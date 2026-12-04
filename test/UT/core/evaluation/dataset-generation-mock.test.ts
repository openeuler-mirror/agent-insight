import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatasetGenerationMock } from '../../../../packages/core/evaluation/adapters/dataset-generation-mock';
import type { DatasetService } from '../../../../packages/core/evaluation/interfaces/dataset-service';

test('trace generation deduplicates source data, publishes a readable dataset and deletes only owned generated rows', async () => {
  let now = 2_000;
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'user', requestId: 'r' };
  const from = new Date(0).toISOString();
  const to = new Date(10_000).toISOString();
  const fixture = ['a', 'b', 'c'].map(letter => {
    const id = letter.repeat(32);
    const spanId = letter.repeat(16);
    return { id, traceId: id, revision: 'd'.repeat(64), name: 'observable', agentName: 'fixture',
      spanCount: 1, status: 'success' as const, timestamp: to, startedAt: to, rootSpanId: spanId };
  });
  const unreachable = async () => { throw new Error('unexpected base mutation'); };
  const datasets: DatasetService = {
    async list() { return { items: [] }; }, get: unreachable, create: unreachable, replace: unreachable, replaceGeneratedMetadata: unreachable, remove: unreachable,
  };
  const mock = createDatasetGenerationMock({
    datasets, now: () => now,
    async listTraces() { return { items: fixture }; },
    async readTrace(_context, id) {
      const trace = fixture.find(row => row.id === id)!;
      return { ...trace, trace, interactions: { items: [] }, spans: [{ traceId: id, spanId: trace.rootSpanId, startTimeUnixNano: '0',
        name: trace.name, attributes: id[0] === 'c' ? { input: 'no output' } : { input: 'same', 'output.value': 'same answer' } }] };
    },
  });
  assert.deepEqual((await mock.options(context, { from, to })).agents, [{ agentKey: 'fixture', name: 'fixture', traceCount: 3 }]);
  const config = { name: 'generated', description: '', platform: 'otlp', agentKey: 'fixture', from, to,
    limit: 3, requestId: '208ecf72-bfd5-7644-8524-313f8eef384f' };
  const ready = await mock.start(context, config);
  assert.deepEqual(await mock.start(context, config), ready);
  await assert.rejects(mock.start(context, { ...config, limit: 1 }), { name: 'ApplicationError' });
  assert.equal((await mock.progress(context, ready.datasetId)).status, 'generating');
  await assert.rejects(mock.datasets.get(context, ready.datasetId), { name: 'ApplicationError' });
  now += 2_000;
  const progress = await mock.progress(context, ready.datasetId);
  assert.equal(progress.stage, 'complete');
  assert.equal(progress.summary?.duplicateCount, 1);
  assert.equal(progress.summary?.exclusions[0].traceCount, 1);
  assert.equal((await mock.datasets.get(context, ready.datasetId)).cases[0].expectedOutput, 'same answer');
  assert.equal((await mock.datasets.list(context, { limit: 10 })).items[0].id, ready.datasetId);
  await mock.releaseSummary(context, ready.datasetId);
  assert.equal((await mock.progress(context, ready.datasetId)).summary, null);
  await assert.rejects(mock.delete({ ...context, principalId: 'other' }, ready.datasetId), { name: 'ApplicationError' });
  const deletion = await mock.delete(context, ready.datasetId);
  assert.ok(deletion);
  assert.equal((await mock.readDeletion(context, deletion.deletionId)).status, 'deleting');
  now += 500;
  assert.equal((await mock.readDeletion(context, deletion.deletionId)).status, 'deleted');
  assert.equal((await mock.datasets.list(context, { limit: 10 })).items.length, 0);
});
