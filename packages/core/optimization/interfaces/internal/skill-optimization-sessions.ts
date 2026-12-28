import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { WriteSession } from '../../../foundation/storage/interfaces/transactional/session';
import type { TeamOptimizationPlan, OptimizationPlan, OptimizationSession, SkillPublication, SkillReference } from '../skill-optimization-service';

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

export interface OptimizationSessionTransactionalRecords {
  listTeamPlans(context: WorkspaceContext, diagnosisId: string): Promise<TeamOptimizationPlan[]>;
  insert(context: WorkspaceContext, record: StoredOptimizationSession): Promise<void>;
  read(context: WorkspaceContext, id: string): Promise<StoredOptimizationSession>;
  updateIn<Result>(db: WriteSession, context: WorkspaceContext, id: string,
    change: (session: StoredOptimizationSession) => Result | Promise<Result>): Promise<Result>;
}
