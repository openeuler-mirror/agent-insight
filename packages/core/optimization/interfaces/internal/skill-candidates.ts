import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { CandidateInput, CandidateRetest, DiagnosisOptimizationFinding, SkillCandidate, SkillCatalogService,
  SkillFiles, SkillOptimizationService, SkillPublication, SkillReference, SkillRetestPlan } from '../skill-optimization-service';

export type StoredCandidate = Omit<SkillCandidate, 'diff' | 'status'> & {
  status: Exclude<SkillCandidate['status'], 'retesting'>;
  fingerprint: string;
  name: string;
  base: SkillReference;
  original: SkillFiles;
  files: SkillFiles;
  sessionId?: string;
  staticEvaluationId?: string;
  diagnosisId?: string;
  retestProofId?: string;
  retestError?: ApiError;
  lease?: { token: string; expiresAt: number };
  publication?: SkillPublication;
};
type PublishCandidate = () => Promise<SkillPublication>;
export interface CandidateStore {
  get(context: WorkspaceContext, id: string): Promise<StoredCandidate | undefined>;
  list(context: WorkspaceContext, skillId: string, version: number, sessionId?: string, diagnosisId?: string): Promise<StoredCandidate[]>;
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
  'proposeFromDiagnosis' | 'retestWithPlan' | 'downloadDraft' | 'downloadCandidate' | 'listCandidates' | 'createCandidate' | 'retestCandidate' | 'publishCandidate' | 'abandonCandidate'>;

export interface OptimizationDiagnosis {
  readonly findings: readonly string[];
  readonly recordedFindings?: readonly (DiagnosisOptimizationFinding & {
    readonly explanation: string;
    readonly skill: { readonly name: string; readonly version: number; readonly digest?: string };
  })[];
  readonly sourceExperimentId?: string;
}

export interface SkillCandidateOptions {
  records: CandidateStore;
  queue: CandidateProofQueue;
  catalog: Pick<SkillCatalogService, 'getVersion'> & {
    resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
  };
  getSession: SkillOptimizationService['getSession'];
  diagnose(context: WorkspaceContext, id: string): Promise<OptimizationDiagnosis>;
  generate(context: WorkspaceContext, input: { original: SkillFiles; findings: readonly string[]; constraints?: string }): Promise<{ files: SkillFiles; summary: string; restoredPaths: string[] }>;
  inspect(files: SkillFiles): { highIssueCount: number };
  assertSingleAgentSource(context: WorkspaceContext, candidate: Pick<StoredCandidate, 'sourceExperimentId'>): Promise<void>;
  inspectSource(context: WorkspaceContext, name: string, input: CandidateInput): Promise<boolean>;
  retest(context: WorkspaceContext, candidate: StoredCandidate): Promise<CandidateRetest>;
}

export interface CandidateTransactionalRecords extends CandidateStore {
  putIn(db: WriteSession, context: WorkspaceContext, entry: StoredCandidate): Promise<StoredCandidate>;
}
