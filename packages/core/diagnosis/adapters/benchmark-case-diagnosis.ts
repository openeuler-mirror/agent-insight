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
      ...row.submissions.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256 })),
      ...row.evidenceArtifacts.map(artifact => ({ id: artifact.artifactId, name: artifact.name, digest: artifact.sha256, evaluationId })),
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
