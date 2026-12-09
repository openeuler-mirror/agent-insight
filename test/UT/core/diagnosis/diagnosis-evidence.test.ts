import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisEvidenceAccess } from '../../../../packages/core/diagnosis/application/diagnosis-evidence';
import { caseDiagnosisContext, readCaseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisEvidenceReader } from '../../../../packages/core/diagnosis/interfaces/diagnosis-evidence-service';
import type { ObservationService } from '../../../../packages/core/observation/interfaces/trace-service';
import type { ArtifactStore } from '../../../../packages/core/foundation/storage';
import type { ObservationExecutionProjection } from '../../../../packages/core/observation/interfaces/observation-browser-service';
const owner = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'r' };
const source = { kind: 'logs', schema: { type: 'log-snapshot', version: '1' }, artifact: { id: 'a', revision: '1', digest: 'sha256:fixed' } };

test('evidence readers dispatch by kind and schema version and keep authorization with their owner', async () => {
  const calls: string[] = [];
  const reader: DiagnosisEvidenceReader = { kind: 'logs', schema: source.schema, async read(context, evidence) {
    calls.push(context.principalId);
    if (context.principalId !== 'owner') throw new Error('Forbidden by source module');
    assert.equal(evidence.artifact.digest, source.artifact.digest);
    return { lines: ['failure'] };
  } };
  const access = createDiagnosisEvidenceAccess({} as ObservationService, {} as ObservationExecutionProjection, {} as ArtifactStore, [reader]);
  assert.deepEqual(await access.read(owner, source), { lines: ['failure'] });
  await assert.rejects(access.read({ ...owner, principalId: 'other' }, source), /Forbidden/);
  await assert.rejects(access.read(owner, { ...source, schema: { ...source.schema, version: '2' } }), e => (e as { definition?: { code: string } }).definition?.code === 'DIAGNOSIS_EVIDENCE_KIND_UNAVAILABLE');
  await assert.rejects(access.read(owner, { ...source, schema: undefined }));
  assert.deepEqual(calls, ['owner', 'other']);
  assert.throws(() => createDiagnosisEvidenceAccess({} as ObservationService, {} as ObservationExecutionProjection, {} as ArtifactStore, [reader, reader]), /Duplicate/);
});

test('source contexts are frozen JSON snapshots and only matching schema versions are consumed', () => {
  const snapshot = { experimentId: 'e', caseId: 'c', inputHash: 'fixed', input: 'query', actualOutput: 'answer', referenceOutput: null, interactionCount: 1, results: [{ id: 'score', evaluator: 'fixture', score: 0 }] };
  const context = caseDiagnosisContext(snapshot);
  snapshot.results[0].score = 1;
  assert.equal(readCaseDiagnosisContext({ contexts: [context] })?.results[0].score, 0);
  assert.equal(readCaseDiagnosisContext({ contexts: [{ ...context, schema: { ...context.schema, version: '2' } }] }), undefined);
  assert.equal(readCaseDiagnosisContext({ contexts: [{ ...context, value: { ...context.value, results: [{ id: 'bad' }] } }] }), undefined);
});
