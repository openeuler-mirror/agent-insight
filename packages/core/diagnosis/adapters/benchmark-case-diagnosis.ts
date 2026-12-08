import type { BenchmarkService } from '../../evaluation/interfaces/benchmark-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { CaseDiagnosisTarget } from '../interfaces/case-diagnosis-service';
import { diagnosisError } from '../validation/diagnosis-input';

const previewBytes = 16 * 1024;

export function createBenchmarkCaseDiagnosisReader(benchmark: Pick<BenchmarkService, 'overview' | 'dataset' | 'report' | 'artifact'>) {
  return async (context: WorkspaceContext, experimentId: string, caseId: string): Promise<CaseDiagnosisTarget> => {
    const { experiment } = await benchmark.overview(context, experimentId);
    const { dataset: pinned } = experiment.plan;
    const [dataset, report] = await Promise.all([
      benchmark.dataset(context, pinned.revision, pinned.id),
      benchmark.report(context, experimentId, { caseId, pageSize: 1 }),
    ]);
    if (dataset.id !== pinned.id || dataset.revision !== pinned.revision || dataset.digest !== pinned.digest) {
      throw diagnosisError('CASE_DIAGNOSIS_DATASET_CHANGED', 'conflict', 'The pinned Benchmark dataset is unavailable.');
    }
    const item = dataset.cases.find(candidate => candidate.id === caseId);
    const row = report.cases.find(candidate => candidate.caseId === caseId);
    if (!item || !row) throw diagnosisError('CASE_DIAGNOSIS_CASE_NOT_FOUND', 'not-found', 'Experiment case not found.');
    const evaluationId = row.evaluation?.evaluationId;
    const submission = row.submissions.find(artifact =>
      artifact.sizeBytes <= previewBytes && /^(?:text\/plain|application\/json)(?:\s*;|$)/i.test(artifact.mediaType));
    const content = submission && await benchmark.artifact(context, submission.artifactId);
    const artifacts = [
      ...row.submissions.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256 })),
      ...row.evidenceArtifacts.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256, evaluationId })),
    ];
    return {
      experimentName: experiment.name,
      input: item.input,
      actualOutput: content ? new TextDecoder().decode(content.bytes.subarray(0, previewBytes)) : '',
      referenceOutput: item.expectedOutput || null,
      traceId: row.execution.traceId ?? undefined,
      interactionCount: 0,
      results: evaluationId && row.score !== null ? [{
        id: evaluationId, evaluator: report.benchmark.evaluatorKey, score: row.score, summary: row.summary ?? undefined,
      }] : [],
      artifacts,
    };
  };
}
