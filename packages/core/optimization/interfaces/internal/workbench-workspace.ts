import type { WorkbenchService } from '../../../evaluation/interfaces/workbench-evaluation-service';
import type { SkillCatalogService, SkillOptimizationService } from '../skill-optimization-service';

export type WorkspaceStore = Pick<WorkbenchService, 'getSession' | 'attachWorkspaceSkill' |
  'linkWorkspaceSession' | 'getStaticEvaluation' | 'getSessionRepair'>;
export type WorkspaceCatalog = SkillCatalogService & Partial<Pick<SkillOptimizationService, 'openSession' | 'getSession' | 'createCandidate'>>;
