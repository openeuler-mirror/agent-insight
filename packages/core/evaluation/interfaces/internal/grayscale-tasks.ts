import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { ObservationService } from '../../../observation/interfaces/trace-service';
import type { DatasetService } from '../dataset-service';
import type { EvaluationConfigurationService } from '../evaluation-configuration-service';
import type { EvaluationTaskRecords } from './evaluation-task-records';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentExecutor } from '../experiment-service';
import type { GrayscaleTaskDraft } from '../grayscale-task-service';

export type Side = 'a' | 'b';

export type GrayscaleCase = { id: string; input: string; expected: string; trace?: { id: string; side: Side; output: string } };

export type SkillFiles = Readonly<Record<string, string>>;

export interface GrayscaleTaskDefinition {
  id: string;
  createdAt: string;
  taskName: string;
  taskDescription?: string;
  draft: GrayscaleTaskDraft;
  files: Partial<Record<Side, SkillFiles>>;
  cases: readonly GrayscaleCase[];
  runtimeKey?: string;
}

export interface GrayscaleTaskRepository {
  previous(context: WorkspaceContext, key: string, digest: string): Promise<GrayscaleTaskDefinition | undefined>;
  get(context: WorkspaceContext, id: string): Promise<GrayscaleTaskDefinition | undefined>;
  list(context: WorkspaceContext): Promise<GrayscaleTaskDefinition[]>;
  create(context: WorkspaceContext, task: GrayscaleTaskDefinition, key: string, digest: string): Promise<GrayscaleTaskDefinition>;
  rename(context: WorkspaceContext, id: string, name: string, description?: string): Promise<GrayscaleTaskDefinition | undefined>;
}

export interface GrayscaleTaskDependencies {
  records: GrayscaleTaskRepository;
  tasks: EvaluationTaskRecords;
  datasets: Pick<DatasetService, 'get'>;
  configs: Pick<EvaluationConfigurationService, 'list'>;
  readTrace: ObservationService['getTraceDetail'];
  readSkillFiles(context: WorkspaceContext, name: string, version: number): Promise<SkillFiles>;
  evaluators: EvaluatorRegistry;
  runtimes: readonly ExperimentExecutor[];
  reporter: ErrorReporter;
}
