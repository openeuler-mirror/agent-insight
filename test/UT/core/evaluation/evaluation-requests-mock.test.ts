import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createDatasetService } from '../../../../packages/core/evaluation/application/datasets';
import type { DatasetPersistence } from '../../../../packages/core/evaluation/interfaces/internal/dataset-persistence';
import { createEvaluationRequestMock } from '../../../../packages/core/evaluation/adapters/evaluation-requests-mock';
import type { DatasetVersion } from '../../../../packages/core/evaluation/interfaces/dataset-service';
import { parseBackflow, parseEvaluationJob, parseTraceBackflowSource } from '../../../../packages/core/evaluation/validation/evaluation-request-input';
import { indexedExecutionTrace } from '../../../../packages/core/observation/application/indexed-observation';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';

test('evaluation requests pin Trace revisions, read back backflow cases and isolate asynchronous jobs', async () => {
  const maxDatasetBytes = 6 * 1024 ** 2;
  const caller = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
  const traceId = 'a'.repeat(32);
  const revision = 'b'.repeat(64);
  const timestamp = new Date(0).toISOString();
  const spanId = 'c'.repeat(16);
  const childId = 'd'.repeat(16);
  const childToolId = 'e'.repeat(16);
  const nextToolId = '1'.repeat(16);
  const siblingToolId = 'f'.repeat(16);
  const trace = { id: traceId, traceId, revision, spanCount: 5, status: 'success' as const,
    timestamp, startedAt: timestamp, name: 'workflow', rootSpanId: spanId };
  const snapshot: ObservationTraceDetail = { ...trace, trace, interactions: { items: [] },
    spans: [
      { traceId, spanId: siblingToolId, parentSpanId: spanId, name: 'sibling tool', startTimeUnixNano: '3', attributes: { kind: 'tool', output: 'sibling output' } },
      { traceId, spanId: childId, parentSpanId: spanId, name: 'child agent', startTimeUnixNano: '1',
        attributes: { 'gen_ai.operation.name': 'invoke_agent', query: 'child question', finalResult: 'child answer' } },
      { traceId, spanId: childToolId, parentSpanId: childId, name: 'child tool', startTimeUnixNano: '2', attributes: { kind: 'tool', output: 'child tool output' } },
      { traceId, spanId: nextToolId, parentSpanId: childId, name: 'next child tool', startTimeUnixNano: '3', attributes: { kind: 'tool' } },
      { traceId, spanId, name: trace.name, startTimeUnixNano: '0', attributes: { input: 'hello', output: 'world', 'skill.name': 'skill' } },
    ] };
  const nested = indexedExecutionTrace({ ...snapshot, spans: [
    snapshot.spans[4],
    { ...snapshot.spans[1], attributes: { kind: 'agent' } },
    { ...snapshot.spans[2], attributes: { kind: 'llm', input: 'own request', output: 'own response' } },
    { ...snapshot.spans[3], attributes: { kind: 'agent' } },
    { ...snapshot.spans[0], parentSpanId: nextToolId, attributes: { role: 'assistant', content: 'delegated answer' } },
  ] }, childId)!;
  assert.equal(nested.rootSpanId, childId);
  assert.equal(nested.spans[0].parentSpanId, undefined);
  assert.equal(nested.spans[0].attributes.input, 'own request');
  assert.equal(nested.spans[0].attributes.output, 'own response');
  assert.equal(nested.trace.spanCount, 4);
  const noReply = indexedExecutionTrace({ ...snapshot, spans: [
    snapshot.spans[4], { ...snapshot.spans[1], attributes: { kind: 'agent', query: '  ' } },
    { ...snapshot.spans[2], attributes: { role: 'user', content: 'own request' } },
    { ...snapshot.spans[3], attributes: { kind: 'agent' } },
    { ...snapshot.spans[0], parentSpanId: nextToolId, attributes: { role: 'assistant', content: 'delegated answer' } },
  ] }, childId)!;
  assert.equal(noReply.spans[0].attributes.input, 'own request');
  assert.equal(noReply.spans[0].attributes.output, undefined);
  assert.deepEqual(nested.interactions.items.map(item => item.id), [childId, childToolId, nextToolId, siblingToolId]);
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
  }, { maxDocumentBytes: maxDatasetBytes });
  let now = 0;
  const service = createEvaluationRequestMock({
    async readTrace(_context, id) {
      assert.equal(id, traceId);
      return snapshot;
    },
    datasets: datasetService, selectExecutionTrace: indexedExecutionTrace, maxDatasetBytes,
    now: () => now,
  });
  const draft = await service.prepareTraceDraft(caller, { traceId });
  assert.deepEqual(draft.source, { traceId, revision });
  assert.equal(draft.values.output, 'world');
  await assert.rejects(service.prepareTraceDraft(caller, { traceId, revision: 'd'.repeat(64) }), { name: 'ApplicationError' });

  const fields = [
    { key: 'custom_output', label: 'Output', type: 'text' as const },
    { key: 'custom_trace', label: 'Flow', type: 'json' as const },
    { key: 'custom_input', label: 'Question', type: 'text' as const },
  ];
  const editedTrace = Array.from({ length: 21 }, (_, index) => ({
    name: `Reviewed step ${index + 1}`, output: 'a'.repeat(110_000),
  }));
  const cases = [{ source: draft.source, values: { custom_output: 'reviewed answer', custom_trace: editedTrace, custom_input: 'reviewed question' } }];
  const fieldMappings = [
    { key: 'custom_output', source: 'output' as const },
    { key: 'custom_trace', source: 'trace' as const },
    { key: 'custom_input', source: 'input' as const },
  ];
  const request = { target: { mode: 'new' as const, name: 'Backflow', fields }, cases, fieldMappings };
  await assert.rejects(service.saveBackflow(caller, { ...request, cases: [{
    source: draft.source, values: { ...cases[0].values, custom_trace: editedTrace.concat(editedTrace) },
  }] }, 'backflow-oversized'), (error: unknown) => {
    assert.equal((error as { definition: { code: string } }).definition.code, 'DATASET_PAYLOAD_TOO_LARGE');
    return true;
  });
  const saved = await service.saveBackflow(caller, request, 'backflow-key');
  assert.deepEqual(await service.saveBackflow(caller, request, 'backflow-key'), saved);
  await assert.rejects(service.saveBackflow(caller, { ...request, cases: [...cases, ...cases] }, 'backflow-key'), { name: 'ApplicationError' });
  const dataset = await datasetService.get(caller, saved.datasetId, saved.revision);
  assert.equal(dataset.cases[0].id, saved.caseIds[0]);
  assert.deepEqual(dataset.cases[0].values, cases[0].values);
  assert.equal(dataset.cases[0].input, 'reviewed question');
  assert.equal(dataset.cases[0].expectedOutput, 'reviewed answer');
  assert.equal(dataset.cases[0].trajectory, JSON.stringify(editedTrace));
  const reused = await service.saveBackflow(caller, { cases, fieldMappings,
    target: { mode: 'existing', datasetId: saved.datasetId, revision: saved.revision } }, 'backflow-more');
  assert.equal(reused.inserted, 0);
  assert.equal(reused.skippedDuplicates, 1);

  const childSource = { traceId, revision, spanId: childId };
  assert.deepEqual(parseTraceBackflowSource({ traceId, spanId: childId }), { traceId, spanId: childId });
  assert.throws(() => parseTraceBackflowSource({ traceId, spanId: 'not-a-span' }), { name: 'ApplicationError' });
  assert.throws(() => parseEvaluationJob({ mode: 'trace_rejudge', trace: childSource }), { name: 'ApplicationError' });
  await assert.rejects(service.prepareTraceDraft(caller, { traceId, spanId }), { name: 'ApplicationError' });
  await assert.rejects(service.prepareTraceDraft(caller, { traceId, spanId: childToolId }), { name: 'ApplicationError' });
  const childDraft = await service.prepareTraceDraft(caller, childSource);
  assert.deepEqual(childDraft.source, childSource);
  assert.equal(childDraft.values.input, 'child question');
  assert.equal(childDraft.values.output, 'child answer');
  assert.deepEqual(childDraft.values.trace, [
    { spanId: childId, name: 'child agent', attributes: snapshot.spans[1].attributes },
    { spanId: childToolId, parentSpanId: childId, name: 'child tool', attributes: snapshot.spans[2].attributes },
    { spanId: nextToolId, parentSpanId: childId, name: 'next child tool', attributes: snapshot.spans[3].attributes },
  ]);
  const append = parseBackflow({ cases: [...cases, { source: childDraft.source, values: {} }], fieldMappings,
    target: { mode: 'existing', datasetId: saved.datasetId, revision: saved.revision } });
  const childSaved = await service.saveBackflow(caller, append, 'backflow-add-child');
  assert.equal(childSaved.inserted, 1);
  assert.equal(childSaved.skippedDuplicates, 1);
  const updated = await datasetService.get(caller, childSaved.datasetId, childSaved.revision);
  const originalId = 'trace-' + createHash('sha256').update(JSON.stringify({ traceId, revision })).digest('hex').slice(0, 32);
  assert.deepEqual(updated.cases.map(row => [row.id, row.expectedOutput]), [
    [originalId, 'reviewed answer'], [childSaved.caseIds[0], 'child answer'],
  ]);
  assert.notEqual(childSaved.caseIds[0], originalId);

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
