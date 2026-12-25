import type { ExperimentCasePageInfo, ExperimentCaseQuery } from './experiment-management-service';
import type { GrayscaleTaskService, WorkbenchExecutionDetails } from './grayscale-task-service';
import type { ExperimentCaseManagement } from './experiment-management-service';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { DatasetVersion, DatasetValue } from './dataset-service';
import type { EvaluationAsset, EvaluatorRef, EvaluatorResult } from './evaluation-service';
import type { ScoreExperimentCase, ExperimentReport, ExperimentState, OrdinaryCaseExecution } from './experiment-service';

export interface WorkbenchAsset {
  readonly name: string;
  readonly version: number;
  readonly sessionId?: string;
}

export type WorkbenchView = 'detail' | 'evaluation' | 'experiment' | 'optimization';
export type WorkbenchPreset = 'trigger' | 'use-case' | 'skill-ab';
export type WorkbenchGateState = 'not_started' | 'running' | 'failed' | 'stale' | 'blocked' | 'passed';

export interface RepairProgress {
  attempt: number;
  batch: number;
  batches: number;
  recovery?: 'length' | 'format' | 'anchor';
  stage: 'editing' | 'checking' | 'finished' | 'failed';
  issueCount: number;
  changedFiles?: number;
  calls: readonly import('../../foundation/model-config/model-configuration-service').ModelUsage[];
}

export interface WorkbenchTask {
  readonly repairProgress?: RepairProgress;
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

export interface WorkbenchSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly skillName: string | null;
  readonly workVersion: number | null;
  readonly source: 'management' | 'uploaded' | 'generated' | null;
  readonly stage: 'empty' | 'ready' | 'busy';
  readonly diagnosisId?: string;
  readonly updatedAt: string;
}

export interface WorkbenchSession extends WorkbenchSessionSummary {
  readonly activeView: WorkbenchView;
  readonly generatorSessionId?: string;
  readonly optSessionId?: string;
  readonly files: Readonly<Record<string, string>>;
  readonly messages: readonly { id: string; role: string; content: string }[];
  readonly tasks: readonly WorkbenchTask[];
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
  | ({ readonly preset: WorkbenchPreset; readonly traceSource: 'generate'; readonly dataset: EvaluationAsset; readonly caseIds: readonly string[] } & ExecutionOptions)
  | { readonly preset: 'use-case'; readonly traceSource: 'existing'; readonly evidence: readonly ScoreExperimentCase[]; readonly watchMode?: boolean; readonly dataset?: EvaluationAsset; readonly caseIds?: readonly string[] }
  | ({ readonly preset: 'skill-ab'; readonly traceSource: 'existing'; readonly traces: readonly { traceId: string; revision: string }[] } & ExecutionOptions)
);

export interface WorkbenchExperiment {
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

export interface WorkbenchRepairAccepted {
  readonly optSessionId: string;
  readonly session: WorkbenchSession;
  readonly task: WorkbenchTask;
  readonly reused: boolean;
}

export interface WorkbenchRepairSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly skillName: string;
  readonly baseVersion: number;
  readonly updatedAt: string;
}

export interface WorkbenchRepairSession extends WorkbenchRepairSessionSummary {
  readonly messages: readonly { id: string; role: 'user' | 'agent'; content: string }[];
  readonly iterations: readonly { draftNumber: number; summary: string; files: Readonly<Record<string, string>>; resolvedIssueIds: readonly string[] }[];
}

export interface WorkbenchRepairPlan {
  readonly id: string;
  readonly status: 'running' | 'applied' | 'failed';
  readonly items: readonly {
    id: string; rank: number; title: string; rationale: string; route: 'core'; targetFile: string; status: 'pending' | 'applied';
  }[];
}

export interface WorkbenchRepairCandidate {
  readonly retest?: WorkbenchRepairRetest | import('../../optimization/interfaces/skill-optimization-service').CandidateRetest;
  readonly id: string;
  readonly createdAt?: string;
  readonly baseVersion: number;
  readonly candidateVersionLabel: string;
  readonly status: 'optimizing' | 'pending_retest' | 'retesting' | 'retest_passed' | 'retest_failed' | 'published' | 'abandoned' | 'optimization_failed' | 'optimization_cancelled';
  readonly publishedVersion?: number;
  readonly summary: string;
  readonly hasRetestableSource: boolean;
  readonly error?: ApiError;
  readonly diff?: readonly { path: string; before?: string; after?: string }[];
}

export interface WorkbenchRepairRetest {
  readonly blockingIssues?: readonly { path: string; summary: string }[];
  readonly rulesRegressed?: boolean;
  readonly experimentId: null;
  readonly sourceScore: number;
  readonly candidateScore: number;
  readonly passed: boolean;
}

export interface WorkbenchEvaluationService {
  repairStaticQuality(context: CallContext, sessionId: string, evaluationId: string, key: string): Promise<WorkbenchRepairAccepted>;
  stopWatch(context: CallContext, experimentId: string): Promise<{ watchMode: false }>;
  renameExperiment(context: CallContext, experimentId: string, name: string): Promise<{ name: string }>;
  getStaticEvaluation(context: CallContext, asset: WorkbenchAsset): Promise<WorkbenchStaticOverview>;
  runStaticEvaluation(context: CallContext, asset: WorkbenchAsset, force: boolean, key: string): Promise<WorkbenchStaticRun>;
  listExperiments(context: CallContext, asset: Omit<WorkbenchAsset, 'sessionId'>, reuseFromId?: string): Promise<WorkbenchExperimentCatalog>;
  createExperiment(context: CallContext, asset: WorkbenchAsset, draft: WorkbenchExperimentDraft, key: string): Promise<WorkbenchCreatedExperiment>;
  generateTriggerDataset(context: CallContext, skillName: string, modelConfigId: string | undefined, key: string): Promise<WorkbenchDataset>;
}

export interface WorkbenchComparisonService {
  retryComparisonCase(context: CallContext, experimentId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
}

export interface WorkbenchService extends WorkbenchEvaluationService, ExperimentCaseManagement, GrayscaleTaskService {
  findWatchTrace(context: CallContext, traceId: string): Promise<ObservationTraceDetail | undefined>;
  getSessionRepair(context: CallContext, sessionId: string): Promise<{ id: string }>;
  listRepairSessions(context: CallContext, name: string, baseVersion: number): Promise<readonly WorkbenchRepairSessionSummary[]>;
  getRepairSession(context: CallContext, id: string): Promise<WorkbenchRepairSession>;
  getRepairPlan(context: CallContext, id: string): Promise<WorkbenchRepairPlan>;
  downloadRepairCandidate(context: CallContext, name: string, version: number, id: string): Promise<Uint8Array>;
  listRepairCandidates(context: CallContext, asset: WorkbenchAsset): Promise<readonly WorkbenchRepairCandidate[]>;
  getRepairPoints(context: CallContext, name: string, version: number): Promise<readonly (WorkbenchStaticIssue & {
    category: string; improvementSuggestion?: string;
  })[]>;
  retestRepairCandidate(context: CallContext, name: string, id: string): Promise<WorkbenchRepairRetest>;
  publishRepairCandidate(context: CallContext, name: string, id: string): Promise<{ version: number }>;
  abandonRepairCandidate(context: CallContext, name: string, id: string): Promise<WorkbenchRepairCandidate>;
  listSessions(context: CallContext): Promise<readonly WorkbenchSessionSummary[]>;
  createSession(context: CallContext, title: string): Promise<WorkbenchSession>;
  getSession(context: CallContext, id: string): Promise<WorkbenchSession>;
  bindSession(context: CallContext, id: string, name: string, version: number): Promise<WorkbenchSession>;
  attachWorkspaceSkill(context: CallContext, id: string, attachment: {
    name: string; version: number; source: NonNullable<WorkbenchSession['source']>; files: Readonly<Record<string, string>>;
  }): Promise<WorkbenchSession>;
  linkWorkspaceSession(context: CallContext, id: string, kind: 'generator' | 'optimization', relatedId: string): Promise<WorkbenchSession>;
  cancelWorkspaceOptimization(context: CallContext, sessionId: string, taskId: string):
    Promise<{ kind: 'settled'; status: 'done' | 'failed' | 'cancelled' }>;
  registerWorkspaceTask(context: CallContext, id: string, type: string, targetRef?: string, expected?: {
    skillName?: string; version?: number;
  }):
    Promise<{ task: WorkbenchTask; reused: boolean; blocked: boolean }>;

  changeSessionView(context: CallContext, id: string, activeView: WorkbenchView): Promise<WorkbenchSession>;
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
