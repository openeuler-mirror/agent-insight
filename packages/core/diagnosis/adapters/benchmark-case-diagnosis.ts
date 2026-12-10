import { createHash } from 'node:crypto';
import type { DiagnosisEvidence } from '../interfaces/diagnosis-service';
import type { ArtifactDiagnosisBundle } from '../interfaces/artifact-diagnosis';
import type { BenchmarkService } from '../../evaluation/interfaces/benchmark-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { CaseDiagnosisResult, CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import { diagnosisError } from '../validation/diagnosis-input';

const previewBytes = 16 * 1024;

export function createBenchmarkCaseDiagnosisReader(benchmark: Pick<BenchmarkService, 'overview' | 'dataset' | 'report' | 'artifact'>) {
  return async (context: WorkspaceContext, experimentId: string, caseId: string): Promise<CaseDiagnosisTarget> => {
    const [{ experiment, results }, report] = await Promise.all([
      benchmark.overview(context, experimentId), benchmark.report(context, experimentId, { caseId, pageSize: 1 }),
    ]);
    const { dataset: pinned } = experiment.plan;
    const row = report.cases.find(candidate => candidate.caseId === caseId);
    const caseMissing = () => diagnosisError('CASE_DIAGNOSIS_CASE_NOT_FOUND', 'not-found', 'Experiment case not found.');
    if (!row) throw caseMissing();
    let input = row.instruction;
    let referenceOutput: string | null = null;
    if (experiment.plan.adapterKey !== 'harbor' || input === undefined) {
      const dataset = await benchmark.dataset(context, pinned.revision, pinned.id);
      if (dataset.id !== pinned.id || dataset.revision !== pinned.revision || dataset.digest !== pinned.digest) {
        throw diagnosisError('CASE_DIAGNOSIS_DATASET_CHANGED', 'conflict', 'The pinned Benchmark dataset is unavailable.');
      }
      const item = dataset.cases.find(candidate => candidate.id === caseId);
      if (!item) throw caseMissing();
      input = item.input;
      referenceOutput = item.expectedOutput || null;
    }
    const evaluationId = row.evaluation?.evaluationId;
    const historicalOfficial = results.find(result => result.caseId === caseId && result.id === evaluationId);
    const scores: CaseDiagnosisResult[] = evaluationId && row.score !== null ? [{
      id: evaluationId, evaluator: report.benchmark.evaluatorKey, score: row.score, summary: row.summary ?? undefined,
      humanScore: historicalOfficial?.humanScore, humanReason: historicalOfficial?.humanReason,
    }] : [];
    for (const result of results) {
      if (result.caseId !== caseId || !result.id || result.id === evaluationId || result.status !== 'scored') continue;
      scores.push({ id: result.id, evaluator: result.evaluator.key, version: result.evaluator.version,
        score: result.score, evidence: result.evidence, humanScore: result.humanScore, humanReason: result.humanReason,
        summary: typeof result.evidence?.summary === 'string' ? result.evidence.summary : undefined });
    }
    const submission = row.submissions.find(artifact =>
      artifact.sizeBytes <= previewBytes && /^(?:text\/plain|application\/json)(?:\s*;|$)/i.test(artifact.mediaType));
    const content = submission && await benchmark.artifact(context, submission.artifactId);
    const artifacts = [
      ...row.submissions.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256, mediaType: artifact.mediaType, sizeBytes: artifact.sizeBytes })),
      ...row.evidenceArtifacts.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256, evaluationId, mediaType: artifact.mediaType, sizeBytes: artifact.sizeBytes })),
    ];
    return {
      experimentName: experiment.name,
      input,
      actualOutput: content ? new TextDecoder().decode(content.bytes.subarray(0, previewBytes)) : '',
      referenceOutput,
      traceId: row.execution.traceId ?? undefined,
      interactionCount: 0,
      results: scores,
      artifacts,
    };
  };
}


/** Authorize through Benchmark before copying fixed content into the diagnosis-owned snapshot. */
export function createBenchmarkArtifactEvidence(benchmark: Pick<BenchmarkService, 'artifact'>,
  snapshots: { freeze(context: WorkspaceContext, bundle: ArtifactDiagnosisBundle): Promise<DiagnosisEvidence> }) {
  return async (context: WorkspaceContext, target: CaseDiagnosisTarget): Promise<DiagnosisEvidence[]> => {
    const files: ArtifactDiagnosisBundle['files'] = [], omitted: ArtifactDiagnosisBundle['omitted'] = [];
    const selected = new Map((target.artifacts ?? []).map(file => [JSON.stringify([file.id, file.evaluationId]), file]));
    let remaining = 128 * 1024;
    for (const file of selected.values()) {
      if (!/^(?:text\/|application\/(?:json|[^;]+\+json|xml|yaml)(?:;|$))/i.test(file.mediaType ?? '')) {
        omitted.push({ id: file.id, name: file.name, reason: 'unsupported-format' }); continue;
      }
      if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes! > 2 * 1024 ** 2 || remaining <= 0 || files.length >= 20) {
        omitted.push({ id: file.id, name: file.name, reason: 'size-limit' }); continue;
      }
      const { artifact, bytes } = await benchmark.artifact(context, file.id, file.evaluationId);
      const digest = file.digest.replace(/^sha256:/, '');
      if (artifact.artifactId !== file.id || artifact.sha256.replace(/^sha256:/, '') !== digest || bytes.length !== file.sizeBytes ||
          artifact.sizeBytes !== bytes.length || artifact.mediaType !== file.mediaType || createHash('sha256').update(bytes).digest('hex') !== digest)
        throw diagnosisError('CASE_DIAGNOSIS_ARTIFACT_CHANGED', 'conflict', 'The recorded Benchmark artifact changed. Preview the case again.');
      let content: string;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { omitted.push({ id: file.id, name: file.name, reason: 'invalid-text' }); continue; }
      const length = Math.min(content.length, 32 * 1024, Math.floor(remaining / 4));
      const excerpt = content.slice(0, length);
      remaining -= Buffer.byteLength(excerpt);
      files.push({ id: file.id, name: file.name, digest: 'sha256:' + digest, mediaType: file.mediaType!, content: excerpt, truncated: excerpt.length < content.length });
    }
    if (!files.length) return [];
    return [await snapshots.freeze(context, { format: 'agent-insight.diagnosis-artifacts', version: 1,
      task: { input: target.input, actualOutput: target.actualOutput, referenceOutput: target.referenceOutput, results: target.results }, files, omitted })];
  };
}
