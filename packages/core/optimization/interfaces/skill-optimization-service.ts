import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';

export type ExternalVerificationResult = 'passed' | 'failed';

export type ExternalSkillVerification =
  | { status: 'pending' }
  | { status: ExternalVerificationResult; verifiedAt: string; verifiedBy: string; note?: string };

export interface SkillVersionSummary {
  version: number;
  createdAt: string;
  changeLog?: string;
  optimizationVerification?: 'manual' | 'platform';
  externalVerification?: ExternalSkillVerification;
}

export interface SkillReference {
  id: string;
  revision: string;
  digest: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  category: string;
  activeVersion: number;
  canManage: boolean;
  isUploaded: boolean;
  versions: SkillVersionSummary[];
}

export type SkillFiles = Readonly<Record<string, string>>;

export interface SkillVersionFiles {
  name: string;
  version: number;
  activeVersion: number;
  skill: SkillReference;
  content: string;
  files: string[];
  fileContents?: SkillFiles;
}

export interface SkillCatalogQuery {
  cursor?: string;
  search?: string;
  category?: string;
  source?: 'all' | 'uploaded' | 'generated';
  page?: number;
  pageSize?: number;
}

export interface SkillWorkflowDefinition {
  summary: string;
  steps: { id: string; name: string; description: string; type: 'action' | 'decision' | 'output'; isOptional?: boolean;
    controlFlowType?: 'required' | 'conditional' | 'loop' | 'optional' | 'handoff' }[];
  branches?: { condition: string; trueStepId: string; falseStepId: string }[];
  conditionalGroups?: { id: string; condition: string; branches: { label: string; stepIds: string[] }[] }[];
  loopGroups?: { id: string; loopCondition: string; bodyStepIds: string[]; expectedMinCount?: number; expectedMaxCount?: number }[];
}

export type SkillFlow = { parsed: false } | {
  parsed: true;
  parsedAt: string;
  flow: SkillWorkflowDefinition;
  mermaidCode: string;
};

export type SkillFlowAnalyzer = (context: WorkspaceContext, content: string) => Promise<Extract<SkillFlow, { parsed: true }> | undefined>;

export interface SkillVersionReceipt { name: string; version: number; isUploaded: boolean }

export interface EnterpriseSkillSync {
  totalSkills: number; successCount: number; failedCount: number;
  results: ({ skillName: string; success: true; version: number } |
    { skillName: string; success: false; error: { code: string; error_id: string; request_id: string; message: string; retryable: boolean } })[];
}

export interface SkillCatalogService {
  getEnterpriseSync(context: CallContext): Promise<{ enabled: boolean; isSyncing: boolean; lastResult?: EnterpriseSkillSync }>;
  syncEnterprise(context: CallContext): Promise<EnterpriseSkillSync>;

  listSkills(context: CallContext, query: SkillCatalogQuery): Promise<{
    items: SkillSummary[]; nextCursor?: string; total: number; page: number; pageSize: number; pages: number;
  }>;
  getSkill(context: CallContext, name: string, previewVersion?: number): Promise<SkillSummary & {
    files: { path: string; size: number; executable: boolean }[];
  }>;
  versionStatistics(context: CallContext, name: string): Promise<{ versions: (SkillVersionSummary & {
    usage: { calls7d: number; agents: number; successRate: number | null; p95Latency: number | null };
    trend: number[]; executions: unknown[];
  })[] }>;
  listLogs(context: CallContext, name: string, version?: number, page?: { cursor?: string; limit: number }): Promise<{ items: unknown[]; total: number; nextCursor?: string }>;
  getVersion(context: CallContext, name: string, version: number, includeFiles: boolean): Promise<SkillVersionFiles>;
  getFile(context: CallContext, name: string, version: number, path: string): Promise<{ isText: true; content: string; size: number; truncated: boolean }>;
  storeSkill(context: CallContext, name: string, files: SkillFiles, activate: boolean, origin?: 'uploaded' | 'generated', operationKey?: string): Promise<SkillVersionReceipt>;
  createVersion(context: CallContext, name: string, content: string, changeLog?: string, operationKey?: string): Promise<SkillVersionReceipt>;
  storeVersionedSkill(context: CallContext, name: string, input: {
    renderContent(version: number): string;
    changeLog: string;
    createIfMissing?: boolean;
  }): Promise<SkillVersionReceipt>;
  activateVersion(context: CallContext, name: string, version: number): Promise<SkillVersionReceipt>;
  recordExternalVerification(context: CallContext, name: string, version: number,
    result: ExternalVerificationResult, note?: string): Promise<SkillVersionSummary>;
  toggleSkill(context: CallContext, name: string, enabled: boolean): Promise<void>;
  deleteSkill(context: CallContext, name: string): Promise<void>;
  deleteVersion(context: CallContext, name: string, version: number): Promise<void>;
  downloadVersion(context: CallContext, name: string, version: number): Promise<Uint8Array>;
  getFlow(context: CallContext, name: string, version: number): Promise<SkillFlow>;
  parseFlow(context: CallContext, name: string, version: number): Promise<SkillFlow>;
}

export interface SkillDraft {
  summary: string;
  files: SkillFiles;
  resolvedIssueIds?: string[];
  appliedPlanItemIds?: string[];
}

export interface SkillDraftVerification {
  restoredPaths: string[];
  missingReferences: string[];
  blockingFindings: number;
}
export interface SkillIteration extends SkillDraft { draftNumber: number }
export interface OptimizationSessionSummary {
  id: string;
  title: string;
  skillName: string;
  baseVersion: number;
  updatedAt: string;
}
export interface OptimizationSession extends OptimizationSessionSummary {
  messages: { id: string; role: 'user' | 'agent'; content: string; verification?: SkillDraftVerification }[];
  iterations: SkillIteration[];
  diagnosisSource?: DiagnosisOptimizationSource;
  diagnosisRun?: DiagnosisOptimizationRun;
}
export interface DiagnosisOptimizationSource {
  id: string;
  workbenchId: string;
  constraints?: string;
  experimentId?: string;
}
export interface DiagnosisOptimizationFinding {
  index: number;
  code?: string;
  evidence?: readonly { traceId?: string; artifact: { id: string; revision: string; digest: string } }[];
}
export type DiagnosisOptimizationEvent =
  | { kind: 'tool'; sequence: number; tool: string; path?: string; status: 'completed' | 'error' }
  | { kind: 'files'; sequence: number; files: { path: string; change: 'added' | 'updated' | 'removed' }[] }
  | { kind: 'verification'; sequence: number; verification: SkillDraftVerification }
  | { kind: 'behavior'; sequence: number; status: 'running' }
  | { kind: 'behavior'; sequence: number; status: 'completed'; result: CandidateRetest }
  | { kind: 'behavior'; sequence: number; status: 'skipped'; reason: 'no-source' | 'static-check-failed' | 'team-required' }
  | { kind: 'behavior'; sequence: number; status: 'failed'; error: import('../../foundation/common/errors/safe-error').ApiError };
export interface DiagnosisOptimizationRun {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  events: DiagnosisOptimizationEvent[];
  candidateId?: string;
  error?: import('../../foundation/common/errors/safe-error').ApiError;
}

export type PlanItemUpdate = {
  route?: 'core' | 'reference' | 'backlog';
  status?: 'pending' | 'dismissed' | 'deferred';
  conflictResolution?: string;
};
export interface PlanItem {
  id: string; rank: number; title: string; route: NonNullable<PlanItemUpdate['route']>;
  status: NonNullable<PlanItemUpdate['status']> | 'applied'; rationale?: string; targetFile?: string | null;
  sourceFinding?: DiagnosisOptimizationFinding;
}
export interface OptimizationPlan { id: string; status: 'draft' | 'applied'; items: PlanItem[] }
export interface SkillPublication { skill: SkillSummary; version: SkillVersionSummary }
export type SourcePointRef = { diagnosisId: string; findingIndex: number };

/** Existing workflows can still contain saved findings from before diagnosis references were required. */
export interface SourceFinding {
  team?: { member: string; traceId: string; spanId: string; executionSpanId?: string; subjectId?: string;
    rootTraceId?: string; revision?: string; caseCount?: number };
  experimentId?: string;
  experimentName?: string;
  diagnosisId?: string;
  findingIndex?: number;
  traceIds?: string[];
  basis?: string;
  reviewedAt?: string;
  traceSource?: 'existing' | 'generate';
  id: string;
  title: string;
  caseIds: string[];
  change: string;
  category: string;
  digest: string;
}
export interface TraceVerificationTarget {
  sourceExperimentId: string;
  agent: string;
  executionTarget: string;
  model?: string;
  agentTimeoutSeconds: number;
}
export interface VerificationSettings {
  sources: string[];
  traceTargets?: TraceVerificationTarget[];
  maxRounds: number;
  /** Inclusive minimum per evaluator. New requests default to 80. Only legacy saved plans omit it. */
  scoreThreshold?: number;
  goal: number;
  early: boolean;
  patience: number;
  protect: boolean;
}
export interface VerificationScore {
  failedCaseIds?: string[];
  /** Cases with lost evaluator passes or lower qualifying scores. May overlap with regressed. */
  protectedDrops?: number;
  total: number;
  initial: number;
  passed: number;
  regressed: number;
  improved: number;
}
export interface VerificationRound extends VerificationScore {
  summary: string;
  round: number;
  experiments: (VerificationScore & { sourceExperimentId: string; experimentId: string; protectedCaseIds?: string[] })[];
}
export interface ExperimentOptimization {
  points: SourceFinding[];
  settings?: VerificationSettings;
  rounds: VerificationRound[];
  bestRound?: number;
  stop?: 'limit' | 'goal' | 'stalled';
  current?: { round: number; ids: string[] };
}

export interface SkillCandidate {
  workflow?: ExperimentOptimization;
  verificationMode?: 'manual' | 'platform';
  manuallyVerifiedAt?: string;
  canConfirmManually?: boolean;
  canRetryVerification?: boolean;
  id: string; baseVersion: number; candidateVersionLabel: string; summary: string;
  status: 'pending_retest' | 'retesting' | 'retest_passed' | 'retest_failed' | 'manual_verified' | 'published' | 'abandoned' | 'optimization_failed';
  createdAt?: string;
  hasRetestableSource: boolean;
  requiresTeamRetest?: boolean;
  sourceDiagnosisId?: string;
  verification?: SkillDraftVerification;
  sourceExperimentId?: string;
  retest?: CandidateRetest;
  publishedVersion?: number;
  error?: import('../../foundation/common/errors/safe-error').ApiError;
  diff: { path: string; before?: string; after?: string }[];
}
export interface CandidateRetest { experimentId: string | null; sourceScore: number; candidateScore: number; passed: boolean }

export interface DiagnosisFindingSelection {
  readonly findings: readonly number[];
  readonly constraints?: string;
}

export type SkillRetestPlan = {
  dataset: SkillReference;
  evaluators: { key: string; version: string; config?: SkillReference }[];
} & (
  | { mode: 'score_only'; evidence: { caseId: string; evidence: { traceId?: string; artifact: SkillReference } }[] }
  | { mode: 'execute_then_score'; executionTarget: string }
);

export interface TeamOptimizationPlan {
  id: string;
  name: string;
  version: number;
  skill: SkillReference;
  selection: DiagnosisFindingSelection;
  updatedAt: string;
}

export interface SkillOptimizationService {
  saveTeamPlan?(context: CallContext, diagnosisId: string, skill: SkillReference, selection: DiagnosisFindingSelection): Promise<{ id: string }>;
  listTeamPlans?(context: CallContext, diagnosisId: string): Promise<TeamOptimizationPlan[]>;
  proposeFromExperiments?(context: WorkspaceContext, asset: SkillReference, points: SourcePointRef[],
    constraints: string | undefined, key: string, verificationMode?: SkillCandidate['verificationMode']): Promise<{ id: string }>;
  confirmManualVerification?(context: CallContext, name: string, id: string): Promise<SkillCandidate>;
  verifyFromExperiments?(context: WorkspaceContext, id: string, settings: VerificationSettings, key: string, files?: SkillFiles): Promise<{ id: string }>;
  proposeFromDiagnosis(context: CallContext, diagnosisId: string, asset: SkillReference, key: string,
    selection?: DiagnosisFindingSelection): Promise<{ id: string }>;
  retestWithPlan(context: CallContext, candidateId: string, plan: SkillRetestPlan, key: string): Promise<{ id: string }>;

  downloadCandidate(context: CallContext, name: string, version: number, id: string): Promise<Uint8Array>;
  listCandidates(context: CallContext, name: string, version: number, diagnosisId?: string): Promise<SkillCandidate[]>;
  listDiagnosisPoints?(context: WorkspaceContext, name: string, version: number, cursor?: string):
    Promise<{ points: SourceFinding[]; nextCursor?: string }>;
  retestCandidate(context: CallContext, name: string, id: string): Promise<CandidateRetest>;
  publishCandidate(context: CallContext, name: string, id: string): Promise<SkillPublication>;
  abandonCandidate(context: CallContext, name: string, id: string): Promise<SkillCandidate>;
}

export type SkillOptimizationWorkspace = SkillCatalogService & SkillOptimizationService;
