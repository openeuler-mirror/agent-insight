import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentExecutor } from '../experiment-service';
import type { ExperimentRetryRecords } from '../experiment-retry-service';
import type { ExperimentTrajectoryReader } from './experiments';
import type { ScoreExperimentWatchCase } from './experiment-watch';
import type { CustomExperimentEvaluators } from './trajectory-custom-evaluators';

export interface ExperimentRetryDependencies {
  records: ExperimentRetryRecords;
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators;
  runtimes: readonly ExperimentExecutor[];
  scoreWatchCase?: ScoreExperimentWatchCase;
  readTrajectory?: ExperimentTrajectoryReader;
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}
