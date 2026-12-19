import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentExecutor } from '../experiment-service';
import type { ExperimentRetryRecords } from '../experiment-retry-service';
import type { ExperimentTrajectoryReader } from './experiments';
import type { ScoreExperimentWatchCase } from './experiment-watch';
import type { CustomExperimentEvaluators } from './trajectory-custom-evaluators';
import type { ObservationService } from '../../../observation/interfaces/trace-service';

export interface ExperimentRetryDependencies {
  records: ExperimentRetryRecords;
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators;
  runtimes: readonly ExperimentExecutor[];
  scoreWatchCase?: ScoreExperimentWatchCase;
  readTrajectory?: ExperimentTrajectoryReader;
  resolveSourceTrace?: (context: WorkspaceContext, source: ArtifactRef) => Promise<string | undefined>;
  readTrace?: ObservationService['getTraceDetail'];
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}
