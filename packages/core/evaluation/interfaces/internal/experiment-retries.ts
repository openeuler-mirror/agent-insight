import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentExecutor } from '../experiment-service';
import type { ExperimentRetryRecords } from '../experiment-retry-service';
import type { ExperimentTrajectoryReader } from './experiments';
import type { ScoreExperimentWatchCase } from './experiment-watch';

export interface ExperimentRetryDependencies {
  records: ExperimentRetryRecords;
  evaluators: EvaluatorRegistry;
  runtimes: readonly ExperimentExecutor[];
  scoreWatchCase?: ScoreExperimentWatchCase;
  readTrajectory?: ExperimentTrajectoryReader;
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}
