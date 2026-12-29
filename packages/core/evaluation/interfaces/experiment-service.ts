import type { TraceEvidence } from '../../observation/interfaces/trace-service';
import type { TeamAsset, TeamQuota, TeamCatalogSync, TeamExecution, TeamTrial } from '../../foundation/device-protocol/evaluation-execution';
export type { TeamAsset, TeamQuota, TeamCatalogSync, TeamExecution };
import type { ExecutionConversation, DeviceSkillExecution } from '../../foundation/device-protocol/evaluation-execution';
import type { ExperimentTraceAgent, ExperimentWatchScope } from './experiment-agent-identity';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationAsset, EvaluationCaseContext, EvaluationValue, EvaluatorInput, EvaluatorRef, EvaluatorResult, EvaluatorRunSettings } from './evaluation-service';
import type { AgentRuntimeOutput } from '../../foundation/agent-runtime/interfaces/agent-runtime';
import type { BenchmarkExperiment } from './benchmark-service';
import type { ExperimentRetryState } from './experiment-retry-service';

export interface PinnedTrajectoryEvaluator {
  id: string;
  name: string;
  version: string;
  category?: 'res' | 'traj';
  systemPrompt: string;
  userPrompt?: string;
  model?: string;
  criteria?: readonly { readonly label: string; readonly note?: string }[];
  skills?: readonly { readonly name: string; readonly rubric: string; readonly bundle?: ArtifactRef }[];
}

export interface CaseTraceSelection {
  readonly caseId: string;
  readonly traceId: string;
  readonly revision: string;
  readonly spanId: string;
  readonly executionSpanId?: string;
}

export interface ScoreExperimentCase extends CaseTraceSelection {
  readonly referenceOutput?: string;
  readonly comparisonSide?: 'a' | 'b';
  readonly comparisonCaseId?: string;
  readonly contextSource?: { readonly dataset: EvaluationAsset; readonly caseId: string };
  readonly inputSource?: { readonly dataset: EvaluationAsset; readonly caseId: string };
}

interface PlanAssets {
  readonly evaluators: readonly EvaluatorRef[];
  readonly evaluatorSettings?: readonly EvaluatorRunSettings[];
  readonly evaluatorDefaults?: Pick<EvaluatorRunSettings, 'timeoutSeconds' | 'maxRetries'>;
}

export const ordinaryExecutionLimits = {
  defaultConcurrency: 1, maxConcurrency: 100,
  defaultTimeoutSeconds: 600, minTimeoutSeconds: 30, maxTimeoutSeconds: 3600,
} as const;

export const legacyExecutionTimeoutSeconds = 120;

interface ExecutionPlanAssets {
  readonly concurrency?: number;
  readonly agentTimeoutSeconds?: number;
  readonly dataset: EvaluationAsset;
  readonly executionTarget: string;
  readonly caseIds?: readonly string[];
}

export interface ExperimentDeviceSelection {
  readonly clientId: string;
  readonly platform: string;
  readonly agent: string;
  readonly model?: string;
}

export interface ExperimentDeviceTarget {
  readonly targetKey: string;
  readonly clientId: string;
  readonly platform: string;
  readonly agent: string;
  readonly hostname?: string | null;
  readonly host?: string;
  readonly models: readonly { readonly id: string; readonly label: string }[];
  readonly supportsGenericTrace: boolean;
  readonly teamSync?: TeamCatalogSync;
  readonly teamQuota?: TeamQuota;
  readonly teamAssets?: readonly TeamAsset[];
  readonly supportsMultiTurn?: boolean;
  readonly supportsSkillSnapshot?: boolean;
  readonly supportsParallelSkillCases?: boolean;
  readonly supportsFaultInjection: boolean;
}

export interface ExperimentDeviceAgent {
  readonly name: string;
  readonly platform?: string;
  readonly traceAgentName?: string;
  readonly label: string;
  readonly traces?: number;
  readonly frameworks: readonly string[];
  readonly executable: boolean;
  readonly targets: readonly ExperimentDeviceTarget[];
}

export interface OrdinaryExperimentTraceSource {
  readonly traceId: string;
  readonly agentId: string;
  readonly agentLabel?: string;
  readonly input: string;
}

export interface ExperimentModelComparison extends ExperimentTraceAgent {
  readonly modelA: string;
  readonly modelB: string;
}

export interface ExperimentModelPair {
  readonly id: string;
  readonly input: string;
  readonly status: 'paired' | 'unpaired' | 'incomparable';
  readonly reason?: 'skill' | 'skill_version' | 'output';
  readonly traceA?: string;
  readonly traceB?: string;
  readonly caseA?: string;
  readonly caseB?: string;
}

export type ExperimentPlan = PlanAssets & (
  | { readonly mode: 'score_only'; readonly dataset?: EvaluationAsset; readonly evidence: readonly ScoreExperimentCase[];
      readonly sourceAgent?: ExperimentTraceAgent;
      readonly watch?: ExperimentWatchScope;
      readonly comparison?: ExperimentModelComparison;
      readonly comparisonPairs?: readonly ExperimentModelPair[] }
  | (ExecutionPlanAssets & { readonly mode: 'execute_then_score' })
  | (ExecutionPlanAssets & { readonly mode: 'device_execute_then_score';
      readonly collaboration?: TeamExecution; readonly deviceSelection: ExperimentDeviceSelection; readonly agentVersion?: EvaluationAsset; readonly agentLabel?: string })
);

export interface ExperimentDraft {
  readonly name: string;
  readonly plan: ExperimentPlan;
}

export interface ExperimentCase extends Pick<EvaluatorInput, 'conversation' | 'skillTrigger' | 'faultInjectionType' | 'referenceDatasetId' | 'referencePoints' | 'referenceTrajectory' | 'evaluationFocus' | 'allowMissingReference'> {
  readonly id: string;
  readonly input: string;
  readonly datasetInput?: string;
  readonly sourceTrial?: ArtifactRef;
  readonly recordedInput?: string;
  readonly reference: string;
  readonly output?: EvaluationValue;
  readonly artifact?: ArtifactRef;
  readonly traceId?: string;
  readonly caseContext?: EvaluationCaseContext;
}

export type FrozenExperimentPlan = ExperimentPlan & {
  /** Internal, never accepted from a draft or returned in a public plan. */
  readonly teamReplay?: { readonly trial: TeamTrial; readonly sourceDigest: string; readonly operation: OptimizationRound };
  readonly cases: readonly ExperimentCase[];
  readonly runtimeVersion?: string;
  readonly customEvaluatorSnapshots?: readonly PinnedTrajectoryEvaluator[];
};

export type ExperimentState = 'draft' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type CaseResult = EvaluatorResult & { readonly teamSnapshot?: TraceEvidence; readonly sourceTrial?: ArtifactRef; readonly traceId?: string; readonly actualOutput?: string };

export interface ExperimentExecutor {
  readonly key: string;
  readonly version: string;
  readonly requiresDeviceSelection?: boolean;
  readonly usesOwnerModel?: boolean;
  executeCase(context: WorkspaceContext, input: {
    readonly runId: string;
    readonly caseId: string;
    readonly prompt: string;
    readonly timeoutMs: number;
    readonly parallelCases?: true;
    readonly conversation?: ExecutionConversation;
    readonly needsTrace?: boolean;
    /** Frees one answer slot. The executor still owes a validated result before scoring. */
    readonly onAnswered?: () => void;
    readonly waitingForTrace?: () => Promise<void>;
    readonly collaboration?: TeamExecution & { readonly trial?: TeamTrial };
    readonly deviceSelection?: ExperimentDeviceSelection;
    readonly skillExecution?: DeviceSkillExecution;
  }): Promise<AgentRuntimeOutput & { sourceTrial?: ArtifactRef; traceUnavailable?: boolean }>;
}

export interface ExperimentListSummary {
  readonly belowMaxCaseCount?: number;
  readonly caseCount: number;
  /** Overall reliability in percent for Harbor reliability runs, otherwise the overall score. */
  readonly overallScore: number | null;
  readonly partial: boolean;
  readonly agentName?: string;
  readonly watchMode?: boolean;
  readonly cancellationPending?: boolean;
}

export interface OptimizationRound {
  readonly taskId: string;
  readonly round: number;
  readonly maxRounds: number;
  readonly sourceExperimentId: string;
}

export interface Experiment extends ExperimentDraft {
  readonly skill?: { readonly disabled?: boolean; readonly name: string; readonly version: number; readonly preset: 'use-case' | 'trigger' | 'skill-ab';
    readonly model?: string; readonly failedCases?: number; readonly draft?: OptimizationRound };
  readonly optimization?: OptimizationRound;
  readonly id: string;
  readonly createdAt: string;
  readonly state: ExperimentState;
  readonly listSummary?: ExperimentListSummary;
}

export interface ExperimentBaselinePoint {
  readonly experimentId: string;
  readonly name: string;
  readonly agentName?: string;
  readonly agentVersion?: string;
  readonly model?: string;
  readonly createdAt: string;
  readonly value: number;
  readonly scoredCases: number;
  readonly totalCases: number;
  readonly isCurrent: boolean;
}

export interface SkillExperimentComparison {
  readonly versionA: number | null;
  readonly versionB: number | null;
  readonly casePairs: readonly { readonly caseA?: string; readonly caseB?: string }[];
}

export interface OrdinaryCaseExecution {
  readonly traceLinkPending?: boolean;
  readonly sourceTrial?: ArtifactRef;
  readonly traceUnavailable?: boolean;
  readonly phase: 'agent' | 'trace' | 'evaluation' | 'result';
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly traceId?: string;
  readonly actualOutput?: string;
  readonly partialResults?: readonly CaseResult[];
  readonly failed?: boolean;
  readonly failure?: { readonly code: string; readonly message: string };
  readonly evaluators: readonly (EvaluatorRef & { state: 'pending' | 'running' | 'scored' | 'unscored' | 'failed' })[];
}

export interface ExperimentReport {
  readonly traceLinksPending?: boolean;
  readonly experiment: Experiment;
  readonly job?: {
    readonly id: string;
    readonly state: Exclude<ExperimentState, 'draft'>;
    readonly caseRetries?: Readonly<Record<string, ExperimentRetryState>>;
    readonly caseProgress?: Readonly<Record<string, OrdinaryCaseExecution>>;
    readonly completedCases: number;
    readonly totalCases: number;
    readonly errorId?: string;
    readonly errorCode?: string;
  };
  readonly results: readonly (CaseResult & { readonly humanScore?: number })[];
  readonly baselineTrend?: readonly ExperimentBaselinePoint[];
  readonly skillComparison?: SkillExperimentComparison;
}

export interface ExperimentListQuery {
  readonly search?: string;
  readonly kind?: 'dataset' | 'trace' | 'benchmark' | 'skill' | 'optimization';
  readonly group?: 'task';
  readonly taskId?: string;
  readonly offset: number;
  readonly limit: number;
}

export interface ExperimentListResult {
  readonly items: readonly (Experiment | BenchmarkExperiment)[];
  readonly total?: number;
}

export interface ExperimentCatalogService {
  listExperiments(context: WorkspaceContext, query?: ExperimentListQuery): Promise<ExperimentListResult>;
}

export interface ExperimentService {
  list(context: WorkspaceContext, ids?: readonly string[]): Promise<readonly Experiment[]>;
  create(context: WorkspaceContext, input: ExperimentDraft, key: string): Promise<Experiment>;
  start(context: WorkspaceContext, id: string, key: string): Promise<{ id: string }>;
  copyAndStart(context: WorkspaceContext, id: string, key: string): Promise<{ id: string; runId: string }>;
  report(context: WorkspaceContext, id: string, options?: { readonly includeBaseline?: boolean }): Promise<ExperimentReport>;
  rename(context: WorkspaceContext, id: string, name: string): Promise<Experiment>;
  cancel(context: WorkspaceContext, id: string): Promise<ExperimentReport>;
  listExecutionTargets(): readonly { key: string; version: string }[];
  listDeviceExecutionTargets(context: WorkspaceContext): Promise<{ agents: readonly ExperimentDeviceAgent[] }>;
}
