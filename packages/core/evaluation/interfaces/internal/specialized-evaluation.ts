import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { SkillReference } from '../../../optimization/interfaces/skill-optimization-service';
import type { DatasetService } from '../dataset-service';
import type { EvaluationTaskRecords } from './evaluation-task-records';
import type { TriggerSet } from '../specialized-evaluation-service';
import type { WorkbenchEvaluationService } from '../workbench-evaluation-service';
import type { WorkbenchQualityRecords } from './workbench-quality-records';
import type { EvaluationTextModel } from './skill-evaluation-model';

export type EvaluationSkillReader = (context: CallContext, name: string, version?: number) =>
  Promise<{ content: string; skill: SkillReference }>;

export interface TriggerSetRepository {
  previous(context: WorkspaceContext, skillId: string, key: string, fingerprint: string): Promise<TriggerSet | undefined>;
  list(context: WorkspaceContext, skillId: string): Promise<TriggerSet[]>;
  get(context: WorkspaceContext, skillId: string, id: string): Promise<TriggerSet | undefined>;
  save(context: WorkspaceContext, skillId: string, key: string, fingerprint: string, make: (version: number, latest?: TriggerSet) => TriggerSet,
    replaceId?: string): Promise<TriggerSet>;
  remove(context: WorkspaceContext, skillId: string): Promise<void>;
}

export interface TriggerActivity {
  selectConfiguration(context: WorkspaceContext, requested?: string): Promise<string>;
  detect(context: WorkspaceContext, input: { configId: string; name: string; description: string; query: string; timeoutMs: number }): Promise<boolean>;
}

export interface SpecializedEvaluationDependencies {
  readSkill: EvaluationSkillReader;
  qualityRecords: Pick<WorkbenchQualityRecords, 'list'>;
  runStatic: WorkbenchEvaluationService['runStaticEvaluation'];
  triggerSets: TriggerSetRepository;
  taskRecords: EvaluationTaskRecords;
  model: EvaluationTextModel;
  triggerActivity: TriggerActivity;
  datasets: Pick<DatasetService, 'create'>;
}
