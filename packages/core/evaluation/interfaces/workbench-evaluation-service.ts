import type { ExperimentCasePageInfo, ExperimentCaseQuery } from './experiment-management-service';
import type { GrayscaleTaskService, WorkbenchExecutionDetails } from './grayscale-task-service';
import type { ExperimentCaseManagement } from './experiment-management-service';
import type { ObservationTraceDetail, TraceEvidence } from '../../observation/interfaces/trace-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { DatasetVersion, DatasetValue } from './dataset-service';
import type { EvaluationAsset, EvaluatorRef, EvaluatorResult } from './evaluation-service';
import type { ScoreExperimentCase, ExperimentReport, ExperimentState, OrdinaryCaseExecution } from './experiment-service';

export interface WorkbenchAsset {
  readonly name: string;
  readonly version: number;
  /** Retained on historical experiments to distinguish unpublished Skill snapshots. */
  readonly sessionId?: string;
}

export type WorkbenchPreset = 'trigger' | 'use-case' | 'skill-ab';
export type WorkbenchGateState = 'not_started' | 'running' | 'failed' | 'stale' | 'blocked' | 'passed';

export interface WorkbenchTask {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly skillName: string;
  readonly version: number;
  readonly resultId?: string;
  readonly targetRef?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly errorId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkbenchStaticScores {
  readonly scores?: Record<string, number>;
  readonly comments?: Record<string, string>;
  readonly maximum?: 5 | 100;
}

export interface WorkbenchStaticOverview {
  readonly skillName: string;
  readonly version: number;
  readonly contentHash: string;
  readonly gate: { state: WorkbenchGateState; highIssueCount: number; message: string };
  readonly evaluation: null | {
    id: string;
    status: string;
    ranAt: string;
    durationMs: number | null;
    errorCode?: string;
    errorMessage?: string;
    errorId?: string;
    scores: WorkbenchStaticScores;
    issues: readonly WorkbenchStaticIssue[];
  };
}

export interface WorkbenchStaticIssue {
  readonly id: string;
  readonly severity: 'high' | 'medium' | 'low';
  readonly summary: string;
  readonly dimension: string;
  readonly evidence?: string;
  readonly reasoning?: string;
  readonly suggestedFix?: string;
}

export interface WorkbenchStaticRun {
  readonly kind: 'running' | 'done' | 'failed';
  readonly overview: WorkbenchStaticOverview;
  readonly task: WorkbenchTask;
  readonly reused: boolean;
}

export interface WorkbenchDataset extends EvaluationAsset {
  readonly name: string;
  readonly caseCount: number;
  readonly datasetKind?: 'ideal_output' | 'benchmark';
  readonly eligiblePresets: readonly WorkbenchPreset[];
}

interface WorkbenchOptions {
  readonly name?: string;
  readonly evaluators?: readonly EvaluatorRef[];
  readonly evaluatorConfigs?: DatasetValue;
  readonly evaluatorExecutionConfig?: DatasetValue;
  readonly compareVersion?: number;
  readonly disableSkill?: boolean;
  readonly versionAEnabled?: boolean;
  readonly versionBEnabled?: boolean;
}

interface ExecutionOptions {
  readonly executionTarget: string;
  readonly model?: string;
  readonly agentTimeoutSeconds?: number;
  readonly executionConcurrency?: number;
  readonly agentOptions?: DatasetValue;
}

export type WorkbenchExperimentDraft = WorkbenchOptions & (
  | ({ readonly preset: WorkbenchPreset; readonly traceSource: 'generate'; readonly dataset: EvaluationAsset;
      readonly caseIds: readonly string[]; readonly agentVersion?: EvaluationAsset } & ExecutionOptions)
  | { readonly preset: 'use-case'; readonly traceSource: 'existing'; readonly evidence: readonly ScoreExperimentCase[]; readonly watchMode?: boolean; readonly dataset?: EvaluationAsset; readonly caseIds?: readonly string[] }
  | ({ readonly preset: 'skill-ab'; readonly traceSource: 'existing'; readonly traces: readonly { traceId: string; revision: string }[] } & ExecutionOptions)
);

export interface ExperimentFinding {
  id: string;
  title: string;
  category: 'business' | 'process' | 'exception' | 'trigger';
  caseIds: string[];
  change: string;
  /** Resolved from the matching executions, never from the diagnosis payload. */
  traceIds?: string[];
  /** Only available for findings saved after review timestamps were introduced. */
  basis?: string;
  reviewedAt?: string;
}

export interface WorkbenchExperiment {
  review?: { failed: number; findings: ExperimentFinding[]; agent?: string; model?: string; host?: string; evaluators: string[] };
  readonly id: string;
  readonly name: string;
  readonly preset: WorkbenchPreset;
  readonly status: ExperimentState;
  readonly traceSource: 'generate' | 'existing';
  readonly caseCount: number;
  readonly createdAt: string;
  readonly grayscaleTaskId?: string;
}

export interface WorkbenchExperimentCatalog {
  readonly experiments: readonly WorkbenchExperiment[];
  readonly reusableDraft?: WorkbenchExperimentDraft;
  readonly datasets: readonly WorkbenchDataset[];
  readonly versions: readonly number[];
  readonly evaluators: readonly (EvaluatorRef & { eligiblePresets: readonly WorkbenchPreset[] })[];
  readonly evaluatorOptionsSupported?: boolean;
  readonly executionTargets: readonly {
    key: string;
    version: string;
    platform: string;
    hostname?: string;
    agent?: string;
    supportsSkillSnapshot: boolean;
    supportsTriggerRouting: boolean;
    models: readonly string[];
    maxConcurrency?: number;
    maxTimeoutSeconds?: number;
  }[];
}

export interface WorkbenchCreatedExperiment {
  readonly experiment: WorkbenchExperiment;
  readonly grayscaleTaskId?: string;
  readonly selectedCaseIds: readonly string[];
}

type WorkbenchCaseStatus = Exclude<ExperimentState, 'draft'>;
type WorkbenchManagedResult = EvaluatorResult & {
  readonly id: string;
  readonly humanScore: null;
  readonly humanReason: null;
  readonly humanBy: null;
  readonly humanAt: null;
  readonly traceId?: string;
};

export interface WorkbenchExperimentCases extends ExperimentCasePageInfo {
  readonly id: string;
  readonly name: string;
  readonly watchMode: boolean;
  readonly cases: readonly {
    id: string;
    input: string;
    expectedOutput?: string;
    actualOutput?: string;
    traceId?: string;
    state: WorkbenchCaseStatus;
    progress?: OrdinaryCaseExecution;
    executionSpanId?: string;
    comparisonSide?: 'a' | 'b';
    comparisonVersion?: number;
    comparisonCaseId?: string;
    datasetCaseId?: string;
  }[];
  readonly results: readonly WorkbenchManagedResult[];
}

export type { WorkbenchExecutionDetails } from './grayscale-task-service';

/** Backend-only evidence from a single saved case, without exposing the dispatched files. */
export interface WorkbenchCaseEvidenceReader {
  readCaseEvidence(context: CallContext, id: string, caseId: string): Promise<{
    readonly detail: WorkbenchExperimentCases;
    readonly pinned?: TraceEvidence;
    readonly trigger?: { description: string };
    readonly skill?: { name: string; version: number; digest: string };
  }>;
}

export interface WorkbenchEvaluationService {
  stopWatch(context: CallContext, experimentId: string): Promise<{ watchMode: false }>;
  renameExperiment(context: CallContext, experimentId: string, name: string): Promise<{ name: string }>;
  getStaticEvaluation(context: CallContext, asset: WorkbenchAsset): Promise<WorkbenchStaticOverview>;
  runStaticEvaluation(context: CallContext, asset: WorkbenchAsset, force: boolean, key: string): Promise<WorkbenchStaticRun>;
  listExperiments(context: CallContext, asset: Omit<WorkbenchAsset, 'sessionId'>, reuseFromId?: string): Promise<WorkbenchExperimentCatalog>;
  createExperiment(context: CallContext, asset: WorkbenchAsset, draft: WorkbenchExperimentDraft, key: string): Promise<WorkbenchCreatedExperiment>;
  generateTriggerDataset(context: CallContext, skillName: string, modelConfigId: string | undefined, key: string, datasetName?: string, skillVersion?: number): Promise<WorkbenchDataset>;
}

export interface WorkbenchComparisonService {
  retryComparisonCase(context: CallContext, experimentId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
}

/** Read-only receipt for an unfinished repair cancelled during the workbench upgrade. */
export interface RetiredRepair {
  readonly id: string;
  readonly skillName: string;
  readonly baseVersion: number;
  readonly updatedAt: string;
  readonly status: 'optimization_cancelled';
  readonly cancellationReason: 'WORKBENCH_REPAIR_RETIRED';
}

export interface RetiredRepairService {
  getRetiredRepair(context: CallContext, id: string): Promise<RetiredRepair & {
    readonly title: string;
    readonly messages: readonly { id: string; role: 'agent'; content: string }[];
    readonly iterations: readonly never[];
  }>;
}

export interface WorkbenchService extends WorkbenchEvaluationService, ExperimentCaseManagement, GrayscaleTaskService {
  findWatchTrace(context: CallContext, traceId: string): Promise<ObservationTraceDetail | undefined>;
  getDataset(context: CallContext, id: string, revision?: string): Promise<DatasetVersion>;
  getSkillVersion(context: CallContext, name: string, version: number, includeFiles: boolean): Promise<{
    skill: EvaluationAsset;
    content: string;
    files: readonly string[];
    version?: number;
    activeVersion?: number;
    fileContents?: Readonly<Record<string, string>>;
  }>;
  reportExperiment(context: CallContext, id: string): Promise<ExperimentReport>;
  experimentCases(context: CallContext, id: string, caseId?: string, page?: ExperimentCaseQuery): Promise<WorkbenchExperimentCases>;
  startExperiment(context: CallContext, id: string, key: string): Promise<{ id: string }>;
  cancelExperiment(context: CallContext, id: string): Promise<ExperimentReport>;
  copyExperiment(context: CallContext, id: string, key: string): Promise<{ id: string; runId: string }>;
  executionDetails(context: CallContext, id: string): Promise<WorkbenchExecutionDetails>;
  execute(context: CallContext, id: string, command: WorkbenchExecutionCommand, key: string): Promise<{ id: string; state: 'running' | 'cancelled' }>;
  updateExecution(context: CallContext, id: string, name: string, description?: string): Promise<WorkbenchExecutionDetails>;
}

export type WorkbenchExecutionCommand =
  | { action: 'start' | 'evaluate'; caseIds: readonly string[] }
  | { action: 'retry-run' | 'retry-execution'; caseId: string; side: 'a' | 'b'; runIndex: number }
  | { action: 'abort' };
