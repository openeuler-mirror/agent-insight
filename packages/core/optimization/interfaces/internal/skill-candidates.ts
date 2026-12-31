import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { DiagnosisRun, DiagnosisSkillBaseline, DiagnosisTaskService } from '../../../diagnosis/interfaces/diagnosis-service';
import type { CandidateRetest, DiagnosisOptimizationFinding, SkillCandidate, SkillCatalogService,
  SkillFiles, SkillOptimizationService, SkillPublication, SkillReference, SkillRetestPlan, SourceFinding, TraceVerificationTarget } from '../skill-optimization-service';

export type StoredCandidate = Omit<SkillCandidate, 'diff' | 'status'> & {
  status: Exclude<SkillCandidate['status'], 'retesting'>;
  /** Source proofs for formal case diagnoses, separate from each finding's diagnosis evidence digest. */
  diagnosisSourceDigests?: Record<string, string>;
  iterationDraft?: { files: SkillFiles; summary: string; index: number };
  constraints?: string;
  fingerprint: string;
  name: string;
  base: SkillReference;
  original: SkillFiles;
  files: SkillFiles;
  sessionId?: string;
  staticEvaluationId?: string;
  diagnosisId?: string;
  retestProofId?: string;
  retryAttempt?: string;
  retestError?: ApiError;
  lease?: { token: string; expiresAt: number };
  publication?: SkillPublication;
};
type PublishCandidate = () => Promise<SkillPublication>;
export interface CandidateStore {
  get(context: WorkspaceContext, id: string): Promise<StoredCandidate | undefined>;
  list(context: WorkspaceContext, skillId: string, version: number, diagnosisId?: string): Promise<StoredCandidate[]>;
  put(context: WorkspaceContext, entry: StoredCandidate): Promise<StoredCandidate>;
  update<Result>(context: WorkspaceContext, id: string, transform: (entry: StoredCandidate, publish: PublishCandidate) => Result | Promise<Result>): Promise<Result>;
}
export type CandidateProof = { id: string; state: string; result?: CandidateRetest; error?: ApiError };
export interface CandidateProofQueue {
  submit(context: WorkspaceContext, candidate: StoredCandidate, plan: SkillRetestPlan, key: string): Promise<{ id: string; active: boolean }>;
  read(context: WorkspaceContext, candidateId: string, proofId: string): Promise<CandidateProof | undefined>;
  latest(context: WorkspaceContext, candidateId: string): Promise<CandidateProof | undefined>;
}
export type SkillCandidateService = Pick<SkillOptimizationService,
  'listTeamPlans' | 'proposeFromDiagnosis' | 'retestWithPlan' | 'downloadCandidate' | 'listCandidates' | 'retestCandidate' | 'confirmManualVerification' | 'publishCandidate' | 'abandonCandidate'>;

export interface OptimizationDiagnosis {
  readonly teamDiagnosis?: true;
  readonly findings: readonly string[];
  readonly recordedFindings?: readonly (DiagnosisOptimizationFinding & {
    readonly explanation: string;
    readonly skill: { readonly name: string; readonly version: number; readonly digest?: string };
  })[];
  readonly sourceExperimentId?: string;
}

export interface SkillCandidateOptions {
  proposeFromExperiments?: SkillOptimizationService['proposeFromExperiments'];
  plans?: Pick<import('./skill-optimization-sessions').OptimizationSessionTransactionalRecords, 'listTeamPlans'>;
  records: CandidateStore;
  queue: CandidateProofQueue;
  catalog: Pick<SkillCatalogService, 'getVersion'> & {
    resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
  };
  diagnose(context: WorkspaceContext, id: string): Promise<OptimizationDiagnosis>;
  generate(context: WorkspaceContext, input: { original: SkillFiles; findings: readonly string[]; constraints?: string }): Promise<{ files: SkillFiles; summary: string; restoredPaths: string[] }>;
  inspect(files: SkillFiles): { highIssueCount: number };
  assertSingleAgentSource(context: WorkspaceContext, candidate: Pick<StoredCandidate, 'sourceExperimentId' | 'requiresTeamRetest'>): Promise<void>;
  retest(context: WorkspaceContext, candidate: StoredCandidate): Promise<CandidateRetest>;
}

export interface CandidateTransactionalRecords extends CandidateStore {
  updateWithSession<T>(context: WorkspaceContext, id: string, update: (entry: StoredCandidate, db: WriteSession) => Promise<T>): Promise<T>;
  putIn(db: WriteSession, context: WorkspaceContext, entry: StoredCandidate): Promise<StoredCandidate>;
}

export interface DiagnosisVerificationSource {
  id: string; name: string; skill: string; version: number; digest: string;
  traceSource: 'existing' | 'generate';
  caseCount?: number;
  failedCases: ReadonlyMap<string, string | undefined>;
  skillFiles?: SkillFiles;
}
export interface VerificationRuntime {
  team?(asset: DiagnosisPointTarget, owner: NonNullable<SourceFinding['team']>):
    Pick<VerificationRuntime, 'diagnosisSource' | 'start' | 'result' | 'cancel'>;
  diagnosisSource?(context: WorkspaceContext, id: string, asset: { name: string; version: number }): Promise<DiagnosisVerificationSource>;
  source(context: WorkspaceContext, id: string, asset?: { name: string; version: number }): Promise<{
    id: string; name: string; skill: string; version: number; digest: string;
    traceSource?: 'existing' | 'generate';
    manualOnly?: boolean;
    findings: { id: string; caseIds: string[]; title: string; change: string; category: string; basis?: string; traceIds?: string[]; reviewedAt?: string }[];
  }>;
  validateTarget?(context: WorkspaceContext, target: TraceVerificationTarget,
    asset?: { name: string; version: number }, digest?: string): Promise<void>;
  start(context: WorkspaceContext, round: {
    taskId: string; round: number; maxRounds: number; sourceExperimentId: string;
  }, digest: string, files: SkillFiles, attempt?: string,
    replay?: { asset: { name: string; version: number }; target: TraceVerificationTarget }): Promise<string>;
  result(context: WorkspaceContext, id: string, sourceId: string, digest: string, active: () => Promise<void>,
    scoreThreshold?: number, protect?: boolean): Promise<{
    score: import('../skill-optimization-service').VerificationRound['experiments'][number]; failed: unknown[];
  }>;
  cancel(context: WorkspaceContext, id: string, taskId: string): Promise<void>;
}

export type DiagnosisPointTarget = Required<DiagnosisSkillBaseline>;
export interface DiagnosisPointOptions {
  catalog: Pick<SkillCatalogService, 'getVersion'>;
  runs: Pick<DiagnosisTaskService, 'getRun' | 'listRuns'>;
  evidence(run: DiagnosisRun, sourceExperimentId?: string): {
    readonly recordedFindings: readonly (Pick<NonNullable<DiagnosisRun['findings']>[number], 'code' | 'explanation' | 'evidence'> &
      { index: number; skill: DiagnosisSkillBaseline })[];
  };
}
export interface DiagnosisPointReader {
  loadDiagnosisPoints(context: WorkspaceContext, name: string, version: number, cursor?: string):
    Promise<{ asset: DiagnosisPointTarget; points: SourceFinding[]; nextCursor?: string }>;
  diagnosisPoint(context: WorkspaceContext, asset: DiagnosisPointTarget, diagnosisId: string, findingIndex: number): Promise<SourceFinding>;
}

export interface VerificationOptions extends DiagnosisPointReader {
  records: CandidateTransactionalRecords;
  runtime: VerificationRuntime;
  catalog: Pick<SkillCandidateOptions['catalog'], 'resolveVersion'>;
  generate: SkillCandidateOptions['generate'];
  inspect: SkillCandidateOptions['inspect'];
  assertSafe(files: SkillFiles): void;
  readProof: CandidateProofQueue['read'];
  enqueue(db: WriteSession, context: WorkspaceContext, id: string, key: string, fingerprint: string): Promise<Pick<CandidateProof, 'id' | 'state'>>;
}
