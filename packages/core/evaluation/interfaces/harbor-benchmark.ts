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

export type ReliabilityClass = string;

export interface ReliabilityCatalog {
  version: string;
  classes: { key: ReliabilityClass; label: string; defaults: string[] }[];
  conditions: { name: string; class: ReliabilityClass; hook: string; summary: string }[];
  defaults: { baselineRepeats: number; perturbedRepeats: number; perturbTools: string[]; maxInjections: number };
}

export interface ReliabilitySelection {
  classes: ReliabilityClass[];
  conditions?: string[];
}

export interface FrozenReliabilityConfig {
  catalogVersion: string;
  classes: ReliabilityClass[];
  conditions: Record<string, ReliabilityClass>;
  baselineRepeats: number;
  perturbedRepeats: number;
  perturbTools: string[];
  maxInjections: number;
}

export interface ReliabilityEvidence {
  contract: string;
  condition: string;
  strict: boolean;
  decided: number;
  applied: number;
  modelFeedbackConfirmed: number;
  providerErrors: number;
  failedChecks: { check: string; detail: string }[];
  tools: string[] | null;
  complete: boolean;
  answerTimedOut?: boolean;
  agentSeconds: number | null;
}

export interface ReliabilitySlot {
  condition: string;
  repeat: number;
}

export interface ReliabilityMetricValue {
  value: number | null;
  observed: number;
  required: number;
  reason: string | null;
}

export interface ReliabilityMetricCalculation {
  terms: readonly (readonly [symbol: string, meaning: string])[];
  formula: string;
  detail: string;
}

export interface ReliabilityMetricSummary extends ReliabilityMetricValue {
  name: string;
  label: string;
  title: string;
  explain: string;
  help: string;
  calculation?: ReliabilityMetricCalculation;
  aggregate: boolean;
  group: string | null;
}

export interface ReliabilityDimensionSummary {
  key: string;
  label: string;
  symbol: string | null;
  explain: string;
  help: string;
  inReliability: boolean;
  listed: boolean;
  score: (ReliabilityMetricValue & { name: string }) | null;
  metrics: ReliabilityMetricSummary[];
}

export type ReliabilityExclusionReason = 'pending' | 'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed';

export interface ReliabilityConditionSummary {
  name: string;
  class: ReliabilityClass | null;
  slots: number;
  accepted: number;
  accuracy: number | null;
  counted: number;
  countedCorrect: number;
  excluded: Record<ReliabilityExclusionReason, number>;
  tasks: number;
  comparableRuns?: {
    baseline: { correct: number; total: number };
    perturbed: { correct: number; total: number };
  };
  baseline: number | null;
  perturbed: number | null;
  ratio: number | null;
  reason: string | null;
}

export interface ReliabilitySummary {
  config: FrozenReliabilityConfig;
  accuracy: {
    overall: number | null;
    byCondition: Record<string, number | null>;
    runs: Record<string, { correct: number; total: number }>;
    baselineRuns: { repeat: number; correct: number; total: number }[];
  };
  dimensions: ReliabilityDimensionSummary[];
  reliability: { value: number | null; usedDimensions: string[]; partial: boolean };
  conditions: ReliabilityConditionSummary[];
  consistency: Record<string, ReliabilityMetricValue>;
  robustness: Record<string, ReliabilityMetricValue>;
  diagnostics: { pairwiseAgreement: ReliabilityMetricValue; allRepeatsCorrect: ReliabilityMetricValue };
}

type SkillSnapshot = import('../../foundation/device-protocol/evaluation-execution').DeviceSkillSnapshot;
export type HarborSkillBinding = SkillSnapshot | { groups: { control: SkillSnapshot | null; skill: SkillSnapshot | null } };

export interface HarborTrial extends HarborTaskSnapshot {
  skillGroup?: 'control' | 'skill';
  expectedSkill?: { name: string; version: number; contentSha256: string; loaded?: boolean } | null;
  runId: string;
  agent: string;
  model: string;
  opencodeAgent?: string;
  reliability?: { condition: string; perturbTools: string[]; maxInjections: number; repeat: number; catalogVersion: string };
}

export interface HarborBenchmark {
  readDatasetAgentTimeout?(cases: readonly HarborTaskSnapshot[]): Promise<{ uniformAgentTimeoutSeconds: number | null; mixedAgentTimeouts: boolean }>;
  bundle(context: WorkspaceContext, cases: readonly HarborTrial[],
    settings: Pick<BenchmarkSelection, 'concurrency' | 'timeoutSeconds'> & { taskMaxExtractedBytes?: number;
      agentSkill?: HarborSkillBinding }):
    Promise<{ artifact: ArtifactRef; timeoutSeconds: number; taskMaxExtractedBytes?: number }>;
  verify(context: WorkspaceContext, trial: HarborTrial, result: ArtifactRef): Promise<
    ({ rewards: Record<string, number>; agentIssue?: BenchmarkCaseResult['agentIssue'] } | { failure: { code: string; message: string } }) & {
      evidence?: ArtifactRef;
      reliabilityEvidence?: ReliabilityEvidence;
      reliabilityEvidenceArchive?: ArtifactRef;
      agentEvidenceArchive?: ArtifactRef;
    }
  >;
  reliabilityCatalog?(signal?: AbortSignal): Promise<ReliabilityCatalog>;
  taskBudgets?(context: WorkspaceContext, cases: readonly HarborTaskSnapshot[]): Promise<{ requiredTimeoutSeconds: number }>;
}

export const harborTrialArtifactName = 'harbor-trial.json';

export function isMountedHarborAgent(platform: string, agent: string): boolean {
  if (platform === 'opencode') return agent !== 'opencode' && Boolean(agent);
  if (platform === 'xiaoo') return agent === 'xiaoo';
  if (platform === 'openjiuwen' || platform === 'jiuwenswarm' || platform === 'jiuwen') {
    return agent === 'jiuwenswarm' || isEnterpriseEvaluationAgent(agent);
  }
  return false;
}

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
