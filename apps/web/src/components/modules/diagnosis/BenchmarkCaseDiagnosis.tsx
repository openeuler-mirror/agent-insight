'use client';
import { ExperimentCaseDiagnosis } from '@/components/modules/evaluation/ExperimentCaseDiagnosis';
import type { BenchmarkCaseResult } from '@/lib/api/modules/evaluation/benchmark';
const ignoreBusy = () => {};
/** Benchmark owns its result and downloads; the shared panel only submits score IDs to diagnosis. */
export function BenchmarkCaseDiagnosis({ projectId, experimentId, evaluatorKey, item }: {
  projectId: string; experimentId: string; evaluatorKey: string; item: BenchmarkCaseResult;
}) {
  const result = item.evaluation && item.score !== null ? { id: item.evaluation.evaluationId,
    evaluator: { key: evaluatorKey }, displayScore: item.score } : undefined;
  return <ExperimentCaseDiagnosis projectId={projectId} id={experimentId} caseId={item.caseId}
    selected={result ? [result] : []} completedCount={result ? 1 : 0}
    evidenceAvailable={!!item.execution.traceId || item.submissions.length > 0 || item.evidenceArtifacts.length > 0}
    evidenceKey={JSON.stringify([item.execution.traceId, item.submissions, item.evidenceArtifacts, item.evaluation, item.score])}
    returnTo={'/experiments/' + encodeURIComponent(experimentId)} onBusyChange={ignoreBusy} />;
}
