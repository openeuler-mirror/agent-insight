import { isEnterpriseEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { BenchmarkCaseResult, BenchmarkManifest, BenchmarkSelection } from './benchmark-service';

export interface HarborTaskSnapshot {
  taskId: string;
  datasetVersion: string;
  publicHash: string;
  hub?: string;
  benchmarkKey?: string;
}

export interface HarborTrial extends HarborTaskSnapshot {
  runId: string;
  agent: string;
  model: string;
  opencodeAgent?: string;
}

export interface HarborBenchmark {
  readDatasetAgentTimeout?(cases: readonly HarborTaskSnapshot[]): Promise<{ uniformAgentTimeoutSeconds: number | null; mixedAgentTimeouts: boolean }>;
  bundle(context: WorkspaceContext, cases: readonly HarborTrial[],
    settings: Pick<BenchmarkSelection, 'concurrency' | 'timeoutSeconds'> & { taskMaxExtractedBytes?: number }):
    Promise<{ artifact: ArtifactRef; timeoutSeconds: number; taskMaxExtractedBytes?: number }>;
  verify(context: WorkspaceContext, trial: HarborTrial, result: ArtifactRef): Promise<
    ({ rewards: Record<string, number>; agentIssue?: BenchmarkCaseResult['agentIssue'] } | { failure: { code: string; message: string } }) & { evidence?: ArtifactRef }
  >;
}

export const harborTrialArtifactName = 'harbor-trial.json';

export function harborAdapterAgent(platform: string, agent: string) {
  if (agent === 'opencode' || (platform === 'opencode' && !agent.startsWith('opencode-host.'))) return 'opencode-v2';
  if ((platform === 'openjiuwen' || platform === 'jiuwenswarm' || platform === 'jiuwen') && isEnterpriseEvaluationAgent(agent)) {
    return 'jiuwenswarm-enterprise';
  }
  return agent;
}

export function harborTaskSnapshot(value: BenchmarkManifest['cases'][number]['evaluationPayload']): HarborTaskSnapshot | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { taskId, datasetVersion, publicHash, hub, benchmarkKey } = value;
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?$/.test(taskId) ||
      typeof datasetVersion !== 'string' || !/^[0-9a-f]{64}$/.test(datasetVersion) ||
      typeof publicHash !== 'string' || !/^[0-9a-f]{64}$/.test(publicHash) ||
      (hub !== undefined && (typeof hub !== 'string' || hub.length > 256)) ||
      (benchmarkKey !== undefined && (typeof benchmarkKey !== 'string' || benchmarkKey.length > 256))) return;
  return { taskId, datasetVersion, publicHash, ...(hub && { hub }), ...(benchmarkKey && { benchmarkKey }) };
}
