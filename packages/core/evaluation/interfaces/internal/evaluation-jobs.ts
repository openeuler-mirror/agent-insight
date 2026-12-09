import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { ObservationService, ObservationSpan } from '../../../observation/interfaces/trace-service';
import type { DatasetService } from '../dataset-service';
import type { EvaluationConfigurationService } from '../evaluation-configuration-service';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { EvaluationTaskRecords } from './evaluation-task-records';
import type { ExperimentExecutor } from '../experiment-service';
import type { EvaluationTextModel } from './skill-evaluation-model';

export interface EvaluationJobDependencies {
  records: EvaluationTaskRecords;
  datasets: Pick<DatasetService, 'get'>;
  configs: Pick<EvaluationConfigurationService, 'list'>;
  evaluators: EvaluatorRegistry;
  runtimes: readonly ExperimentExecutor[];
  readTrace: ObservationService['getTraceDetail'];
  readEvidence(context: WorkspaceContext, source: { traceId?: string; artifact: { id: string; revision: string; digest: string } }):
    Promise<{ traceId: string; spans: readonly ObservationSpan[] }>;
  model: EvaluationTextModel;
  reporter: ErrorReporter;
}
