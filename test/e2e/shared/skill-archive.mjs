import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { activeCoreWorkbenchCancellations } from '../../../src/lib/storage-core/workbench-results.ts';
import { readExperimentEvidence } from './storage-evidence.mjs';

export function stableHash(value) {
  const stable = item => Array.isArray(item) ? item.map(stable) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, stable(entry)])) : item;
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

export function assertCandidateProof(experiment, username, record, dataset) {
  assert.equal(experiment.user, username);assert.equal(experiment.optimizationRecordId, record.id);assert.equal(experiment.sourceExperimentId, record.sourceExperimentId);
  const snapshot = JSON.parse(experiment.configSnapshotJson);const proof = snapshot.verification;
  assert.equal(snapshot.verificationOnly, true);assert.equal(proof.version, 1);assert.equal(proof.candidateHash, stableHash(record.candidateFiles));
  assert.equal(proof.datasetId, dataset.id);assert.deepEqual(proof.caseIds, dataset.cases.map(item => item.id));assert.equal(proof.inputHash, stableHash(dataset.cases));
  assert.equal(typeof proof.result.ok, 'boolean');assert.equal(proof.result.fullCoverage, true);assert.equal(proof.result.measured, 1);assert.ok(!proof.result.incomplete && !proof.result.skipped);
  return snapshot;
}

export function candidateVerificationDiagnostics(database, username, record, dataset) {
  const db = new DatabaseSync(database, { readOnly: true });
  const status = value => ['pending_retest', 'retesting', 'retest_passed', 'retest_failed', 'optimizing', 'done', 'partial', 'failed', 'cancelled', 'running', 'draft'].includes(value) ? value : 'other';
  try {
    const rows = id => db.prepare('SELECT id, executionId, datasetInput, input, referenceOutput, actualOutput FROM ExperimentCase WHERE experimentId=? AND deletedAt IS NULL ORDER BY id').all(id).map(item => ({ ...item, results: db.prepare('SELECT evaluatorId, status, verdict, score, pointsJson, humanScore FROM ExperimentEvalResult WHERE caseId=? ORDER BY evaluatorId').all(item.id) }));
    const experiments = db.prepare('SELECT * FROM Experiment WHERE user=? AND optimizationRecordId=? ORDER BY createdAt DESC LIMIT 10').all(username, record.id).map(experiment => {
      let snapshot;try { snapshot = JSON.parse(experiment.configSnapshotJson || '{}'); } catch { return { validSnapshot: false }; }
      const proof = snapshot.verification || {};
      const source = db.prepare('SELECT * FROM Experiment WHERE user=? AND id=? AND deletedAt IS NULL').get(username, experiment.sourceExperimentId);
      const selected = (Array.isArray(proof.caseIds) ? proof.caseIds : []).map(id => dataset.cases.find(item => item.id === id));
      return {
        status: status(experiment.status), archived: Boolean(experiment.deletedAt), proofVersion: proof.version === 1,
        candidateMatches: proof.candidateHash === stableHash(record.candidateFiles),
        candidateConfigMatches: proof.candidateConfigHash === stableHash({ ...snapshot, verification: undefined }),
        sourceFound: Boolean(source), sourceMatches: Boolean(source && source.evaluatorIdsJson === experiment.evaluatorIdsJson && source.evaluatorConfigsJson === experiment.evaluatorConfigsJson && proof.sourceHash === stableHash({ snapshot: source.configSnapshotJson, evaluators: source.evaluatorIdsJson, configs: source.evaluatorConfigsJson })),
        baselineRowsMatch: Boolean(source && proof.baselineHash === stableHash(rows(source.id))),
        resultRowsMatch: proof.resultsHash === stableHash(rows(experiment.id)),
        inputMatches: proof.datasetId === dataset.id && selected.length === dataset.cases.length && selected.every(Boolean) && proof.inputHash === stableHash(selected),
        cancelled: db.prepare('SELECT COUNT(*) AS count FROM ExperimentCancellation WHERE experimentId IN (?, ?)').get(experiment.id, experiment.sourceExperimentId).count > 0,
        fullCoverage: proof.result?.fullCoverage === true, resultBound: proof.result?.experimentId === experiment.id,
      };
    });
    return { status: status(record.status), linkedLiveExperiment: Boolean(record.retestExperimentId), linkedVerification: record.sourceRefs.some(ref => ref.type === 'verification-result'), experiments };
  } finally { db.close(); }
}

export async function readArchivedVerification(ctx, record, dataset) {
  const ref = record.sourceRefs.find(item => item.type === 'verification-result' && item.experimentDeleted && item.fullCoverage);
  assert.ok(ref?.experimentId, 'No archived candidate verification reference');
  const archive = record.sourceRefs.find(item => item.type === 'verification-cleanup');
  assert.ok(archive?.experimentIds?.includes(ref.experimentId), 'Expected an archived experiment');
  const { experiment, executions } = await readExperimentEvidence(ctx, ref.experimentId);
  assert.equal(experiment.status, 'done');
  const snapshot = assertCandidateProof(experiment, ctx.account.username, record, dataset);
  const proof = snapshot.verification;
  assert.match(proof.controllerProof, /^[0-9a-f]{64}$/);
  assert.equal(proof.candidateConfigHash, stableHash({ ...snapshot, verification: undefined }));
  const { experiment: source } = await readExperimentEvidence(ctx, experiment.sourceExperimentId);
  assert.equal(source.evaluatorIdsJson, experiment.evaluatorIdsJson);
  assert.equal(source.evaluatorConfigsJson, experiment.evaluatorConfigsJson);
  assert.equal(proof.sourceHash, stableHash({ snapshot: source.configSnapshotJson, evaluators: source.evaluatorIdsJson, configs: source.evaluatorConfigsJson }));
  const rows = item => item.cases.filter(row => !row.deletedAt).sort((a, b) => a.id.localeCompare(b.id)).map(row => ({
    id: row.id, executionId: row.executionId, datasetInput: row.datasetInput, input: row.input,
    referenceOutput: row.referenceOutput, actualOutput: row.actualOutput,
    results: [...row.results].sort((a, b) => a.evaluatorId.localeCompare(b.evaluatorId)).map(result => ({
      evaluatorId: result.evaluatorId, status: result.status, verdict: result.verdict, score: result.score,
      pointsJson: result.pointsJson, humanScore: result.humanScore, coreResult: result.coreResult,
    })),
  }));
  assert.equal(proof.baselineHash, stableHash(rows(source)));
  assert.equal(proof.resultsHash, stableHash(rows(experiment)));
  assert.equal(activeCoreWorkbenchCancellations(source).length, 0);
  assert.equal(activeCoreWorkbenchCancellations(experiment).length, 0);
  const cases = experiment.cases.filter(row => !row.deletedAt).map(row => ({
    ...row, taskId: row.taskId || executions.find(execution => execution.id === row.executionId)?.taskId,
  }));
  const results = cases.flatMap(row => row.results);
  return { ...experiment, configSnapshot: snapshot, cases, results, archivedEvidence: true };
}
