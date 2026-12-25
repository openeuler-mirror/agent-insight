import { createHash } from 'node:crypto';
import type { Experiment, ExperimentBaselinePoint, ExperimentPlan } from '../interfaces/experiment-service';
import { summarizeExperimentList } from './experiment-list';

const assetKey = ({ id, revision, digest }: NonNullable<ExperimentPlan['dataset']>) => [id, revision, digest];

export function experimentBaselineKey(plan: ExperimentPlan, frozenCaseIds: readonly string[] = []): string {
  const evaluators = plan.evaluators.map(item => JSON.stringify([item.key, item.version])).sort();
  const cases = plan.mode === 'score_only' ? plan.evidence.map(item => JSON.stringify([
    item.caseId, item.referenceOutput,
    ...(!plan.dataset ? [item.traceId, item.revision, item.spanId] : []),
    item.contextSource && [assetKey(item.contextSource.dataset), item.contextSource.caseId],
  ])).sort() : [...frozenCaseIds].sort();
  const variant = plan.mode === 'score_only' ? plan.comparison ?? plan.watch :
    plan.mode === 'device_execute_then_score' && plan.collaboration ? plan.collaboration.assetRef : undefined;
  return createHash('sha256').update(JSON.stringify([
    plan.mode, plan.dataset && assetKey(plan.dataset), evaluators, cases, ...(variant ? [variant] : []),
  ])).digest('hex');
}

type PointResult = { caseId: string } & (
  | { status: 'scored'; score: number; humanScore?: number }
  | { status: 'unscored' }
);

export function experimentBaselinePoint(
  experiment: Experiment, totalCases: number, results: readonly PointResult[], currentId: string,
): ExperimentBaselinePoint | undefined {
  const { overallScore } = summarizeExperimentList(experiment.state === 'failed' ? 'partial' : experiment.state, totalCases, results, row =>
    row.status === 'scored' ? row.humanScore : undefined);
  if (overallScore === null) return undefined;
  const { plan } = experiment;
  const metadata = plan.mode === 'device_execute_then_score'
    ? { agentName: plan.deviceSelection.agent, model: plan.deviceSelection.model,
      ...(plan.agentVersion && { agentVersion: plan.agentVersion.revision }) }
    : plan.mode === 'execute_then_score' ? { agentName: plan.executionTarget } : {};
  return {
    experimentId: experiment.id, name: experiment.name, createdAt: experiment.createdAt, value: overallScore,
    scoredCases: new Set(results.filter(row => row.status === 'scored').map(row => row.caseId)).size,
    totalCases, isCurrent: experiment.id === currentId, ...metadata,
  };
}
