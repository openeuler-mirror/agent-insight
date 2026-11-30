import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatasetService, type DatasetPersistence } from '../../../../packages/core/evaluation/application/datasets';
import { createEvaluationRequestMock } from '../../../../packages/core/evaluation/adapters/evaluation-requests-mock';
import type { DatasetVersion } from '../../../../packages/core/evaluation/dataset-service';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/trace-service';

test('evaluation requests pin Trace revisions, read back backflow cases and isolate asynchronous jobs', async () => {
  const caller = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const traceId = 'a'.repeat(32);
  const revision = 'b'.repeat(64);
  const timestamp = new Date(0).toISOString();
  const spanId = 'c'.repeat(16);
  const trace = { id: traceId, traceId, revision, spanCount: 1, status: 'success' as const,
    timestamp, startedAt: timestamp, name: 'workflow', rootSpanId: spanId };
  const snapshot: ObservationTraceDetail = { ...trace, trace, interactions: { items: [] },
    spans: [{ traceId, spanId, name: trace.name, startTimeUnixNano: '0', attributes: { input: 'hello', output: 'world', 'skill.name': 'skill' } }] };
  const datasetRows = new Map<string, DatasetVersion>();
  const put = (input: Parameters<DatasetPersistence['create']>[1], rev: string) => {
    const row = { ...input.document, id: input.id, revision: rev, digest: input.digest,
      caseCount: input.document.cases.length, createdAt: input.timestamp, updatedAt: input.timestamp };
    datasetRows.set(row.id, row);
    return row;
  };
  const datasetService = createDatasetService({
    async list() { return [...datasetRows.values()]; },
    async get(_context, id) { return datasetRows.get(id); },
    async create(_context, input) { return put(input, '1'); },
    async replace(_context, input) { return put(input, String(Number(input.expectedRevision) + 1)); },
    async remove(_context, id) { return datasetRows.delete(id); },
  });
  let now = 0;
  const service = createEvaluationRequestMock({
    async readTrace(_context, id) {
      assert.equal(id, traceId);
      return snapshot;
    },
    datasets: datasetService,
    now: () => now,
  });
  const draft = await service.prepareTraceDraft(caller, { traceId });
  assert.deepEqual(draft.source, { traceId, revision });
  assert.equal(draft.values.output, 'world');
  await assert.rejects(service.prepareTraceDraft(caller, { traceId, revision: 'd'.repeat(64) }), { name: 'ApplicationError' });

  const fields = [{ key: 'custom_output', label: 'Output', type: 'text' as const }];
  const cases = [{ source: draft.source, values: {} }];
  const fieldMappings = [{ key: 'custom_output', source: 'output' as const }];
  const request = { target: { mode: 'new' as const, name: 'Backflow', fields }, cases, fieldMappings };
  const saved = await service.saveBackflow(caller, request, 'backflow-key');
  assert.deepEqual(await service.saveBackflow(caller, request, 'backflow-key'), saved);
  await assert.rejects(service.saveBackflow(caller, { ...request, cases: [...cases, ...cases] }, 'backflow-key'), { name: 'ApplicationError' });
  const dataset = await datasetService.get(caller, saved.datasetId, saved.revision);
  assert.equal(dataset.cases[0].id, saved.caseIds[0]);
  assert.deepEqual(dataset.cases[0].values, { custom_output: 'world' });
  const reused = await service.saveBackflow(caller, { cases, fieldMappings,
    target: { mode: 'existing', datasetId: saved.datasetId, revision: saved.revision } }, 'backflow-more');
  assert.equal(reused.inserted, 0);
  assert.equal(reused.skippedDuplicates, 1);

  const spec = { mode: 'trace_rejudge' as const, trace: draft.source };
  const job = await service.submit(caller, spec, 'submit-job-id');
  assert.equal((await service.get(caller, job.id)).state, 'queued');
  await assert.rejects(service.get({ ...caller, principalId: 'other' }, job.id), { name: 'ApplicationError' });
  now += 1700;
  assert.equal((await service.get(caller, job.id)).state, 'succeeded');
  assert.equal((await service.results(caller, job.id, { limit: 10 })).items.length, 1);
  assert.deepEqual(await service.readRecord(caller, job.id), { evaluation: { skillName: 'skill', version: 1 } });
  assert.equal((await service.list(caller, { traceId, state: 'active' })).items.length, 0);

  const another = await service.submit(caller, spec, 'another-job-id');
  assert.equal((await service.stopOwnedRuns(caller)).abortedEvalRuns, 1);
  assert.equal((await service.get(caller, another.id)).state, 'cancelled');
  assert.equal((await service.stopOwnedRuns(caller)).abortedEvalRuns, 0);
});
