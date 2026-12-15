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


test('Trace action capabilities and optimization evidence share eligibility without requiring an experiment or renderer', async () => {
  const { diagnosisRunCapabilities, diagnosisOptimizationEvidence } = await import('../../../../packages/core/diagnosis/application/diagnosis-optimization-evidence');
  const skill = { name: 'reader', version: 1, digest: 'sha256:' + 'a'.repeat(64) };
  const evidence = [{ traceId: 'trace', artifact: source.artifact }];
  const run = { id: 'run', state: 'completed' as const, evidence, skills: [skill], findings: [
    { code: 'eligible', explanation: 'Repair the bound Skill', skill, evidence },
    { code: 'unbound', explanation: 'Tool failure', evidence },
    { code: 'no-evidence', explanation: 'Unsupported change', skill, evidence: [] },
  ] };
  assert.deepEqual(diagnosisRunCapabilities(run), { skillOptimization: { available: true, eligibleFindings: [0] }, skillVerification: { executionId: 'trace' } });
  const optimization = diagnosisOptimizationEvidence(run);
  assert.equal(optimization.sourceExperimentId, undefined);
  assert.deepEqual(optimization.recordedFindings.map(finding => finding.index), [0]);
  assert.deepEqual(diagnosisRunCapabilities({ ...run, state: 'running' }).skillOptimization,
    { available: false, eligibleFindings: [], reason: 'run-incomplete' });
  assert.equal(diagnosisRunCapabilities({ ...run, skills: [], findings: [] }).skillOptimization.reason, 'skill-unrecorded');
  assert.equal(diagnosisRunCapabilities({ ...run, findings: [run.findings[1]] }).skillOptimization.reason, 'findings-unlinked');
  assert.equal(diagnosisRunCapabilities({ ...run, evidence: [...evidence, { ...evidence[0], traceId: 'other' }] }).skillVerification, undefined);
  const other = { ...skill, name: 'other' };
  const multi = diagnosisOptimizationEvidence({ ...run, findings: [...run.findings, { ...run.findings[0], skill: other }] });
  const { recordedDiagnosisFindings } = await import('../../../../packages/core/optimization/application/skill-candidates');
  assert.equal(recordedDiagnosisFindings(multi, skill, { findings: [0] }).length, 1);
  assert.throws(() => recordedDiagnosisFindings(multi, skill, { findings: [3] }));
  assert.throws(() => recordedDiagnosisFindings(multi, skill, { findings: [2] }));
});


test('artifact snapshots enforce identity, byte size, immutable content and Benchmark digest authorization', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { createFilesystemArtifactStore } = await import('../../../../packages/core/foundation/storage/adapters/artifacts/filesystem');
  const { createArtifactDiagnosisEvidence } = await import('../../../../packages/core/diagnosis/adapters/artifact-diagnosis-evidence');
  const { createBenchmarkArtifactEvidence } = await import('../../../../packages/core/diagnosis/adapters/benchmark-case-diagnosis');
  const root = await mkdtemp(join(tmpdir(), 'diagnosis-artifact-ut-')); t.after(() => rm(root, { recursive: true, force: true }));
  const snapshots = createArtifactDiagnosisEvidence(createFilesystemArtifactStore(root));
  const bytes = Buffer.from('{"result":"wrong"}');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const metadata = { artifactId: 'file', name: 'answer.json', mediaType: 'application/json', sha256: digest, sizeBytes: bytes.length };
  let reads = 0;
  const freeze = createBenchmarkArtifactEvidence({ async artifact(context, id, evaluationId) {
    assert.equal(context.principalId, owner.principalId); assert.equal(id, 'file'); assert.equal(evaluationId, 'score'); reads++;
    return { artifact: metadata, bytes };
  } }, snapshots);
  const target = { input: 'query', actualOutput: '', referenceOutput: null, interactionCount: 0, results: [],
    artifacts: [{ id: 'file', name: metadata.name, digest, mediaType: metadata.mediaType, sizeBytes: bytes.length, evaluationId: 'score' }] };
  const [source] = await freeze(owner, target); assert.equal(reads, 1); assert.ok(source.artifact.sizeBytes);
  const bundle = await snapshots.reader.read(owner, source) as { files: { content: string }[] };
  assert.equal(bundle.files[0].content, bytes.toString());
  await assert.rejects(snapshots.reader.read({ ...owner, principalId: 'other' }, source), error => (error as { definition?: { code: string } }).definition?.code === 'DIAGNOSIS_EVIDENCE_FORBIDDEN');
  await assert.rejects(snapshots.reader.read(owner, { ...source, artifact: { ...source.artifact, sizeBytes: source.artifact.sizeBytes! + 1 } }));
  await assert.rejects(freeze(owner, { ...target, artifacts: [{ ...target.artifacts[0], digest: '0'.repeat(64) }] }), error => (error as { definition?: { code: string } }).definition?.code === 'CASE_DIAGNOSIS_ARTIFACT_CHANGED');
  assert.deepEqual(await freeze(owner, { ...target, artifacts: [{ ...target.artifacts[0], mediaType: 'application/octet-stream' }] }), []);
  assert.equal(reads, 2, 'Unsupported binary content must not be fetched');
});
