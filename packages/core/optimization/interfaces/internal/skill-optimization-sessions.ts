import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { SettingDocument } from '../../../foundation/settings/setting-service';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { OptimizationPlan, OptimizationPoint, OptimizationSession, OptimizationSessionSummary, SkillCatalogService,
  SkillFiles, SkillPublication, SkillReference } from '../skill-optimization-service';

export type StoredOptimizationSession = OptimizationSession & {
  base: SkillReference;
  plan?: OptimizationPlan;
  applied: Record<number, SkillPublication>;
  draftSequence: number;
  revision: number;
  diagnosisRunId?: string;
  opening?: { fingerprint: string };
  closed?: true;
};

type PublishDraft = (files: SkillFiles, summary: string) => Promise<SkillPublication>;
export interface OptimizationSessionStore {
  list(context: WorkspaceContext, skillId: string, version: number): Promise<OptimizationSessionSummary[]>;
  insert(context: WorkspaceContext, record: StoredOptimizationSession): Promise<void>;
  read(context: WorkspaceContext, id: string, includeClosed?: boolean): Promise<StoredOptimizationSession>;
  update<Result>(context: WorkspaceContext, id: string,
    change: (session: StoredOptimizationSession, publish: PublishDraft) => Result | Promise<Result>): Promise<Result>;
  remove(context: WorkspaceContext, id: string): Promise<void>;
}

interface SkillInspection {
  declaredName?: string;
  issues: readonly (Pick<OptimizationPoint, 'id' | 'summary' | 'severity' | 'evidence'> & {
    path: string; dimension: string; suggestedFix: string;
  })[];
  redacted: ReadonlyMap<string, string>;
  highIssueCount: number;
}

export interface SkillOptimizationSessionOptions {
  projectId: string;
  catalog: Pick<SkillCatalogService, 'getVersion'>;
  records: OptimizationSessionStore;
  inspect(files: SkillFiles): SkillInspection;
  instructions?: string;
  resolution: (skillId: string, version: number) => SettingDocument<Record<string, string>>;
  readDiagnosisRun?: (context: WorkspaceContext, id: string) => Promise<OptimizationSession['diagnosisRun']>;
  bindCompletion(context: WorkspaceContext, taskId: string): Promise<
    (context: WorkspaceContext, prompt: string, attempt: number) => Promise<string>>;
}

export interface OptimizationSessionTransactionalRecords extends OptimizationSessionStore {
  insertIn(db: WriteSession, context: WorkspaceContext, record: StoredOptimizationSession): Promise<boolean>;
  updateIn<Result>(db: WriteSession, context: WorkspaceContext, id: string,
    change: (session: StoredOptimizationSession, publish: PublishDraft) => Result | Promise<Result>): Promise<Result>;
}
