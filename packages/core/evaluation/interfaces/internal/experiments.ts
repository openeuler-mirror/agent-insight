import type { TraceEvidence } from '../../../observation/interfaces/trace-service';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../../foundation/common/errors/app-error';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { ObservedExecution } from '../../../observation/interfaces/observation-browser-service';
import type { DatasetService } from '../dataset-service';
import type { AgentEvaluationVersionService } from '../agent-evaluation-version-service';
import type { EvaluatorRef, EvaluatorRegistry, EvaluationEvidence, EvaluationEvidenceReader, EvaluationValue } from '../evaluation-service';
import type { CaseResult, CaseTraceSelection, ExperimentExecutor, ExperimentService, OrdinaryCaseExecution } from '../experiment-service';
import type { ExperimentRecords } from './experiment-records';
import type { ExperimentComparisonTraceReader } from './experiment-model-comparison';
import type { ScoreExperimentWatchCase } from './experiment-watch';
import type { CustomExperimentEvaluators } from './trajectory-custom-evaluators';

export interface ExperimentEvidence {
  readOutputs(context: WorkspaceContext, trace: Pick<CaseTraceSelection, 'traceId' | 'revision' | 'executionSpanId'> & { includeTeam?: boolean }, key: string):
    Promise<{ artifact: ArtifactRef; outputs: ReadonlyMap<string, EvaluationValue>; input?: string; inputForSpan?(spanId: string): string | undefined }>;
  readTrajectory?: ExperimentTrajectoryReader;
}

export type ExperimentTrajectoryReader = (context: WorkspaceContext, traceId: string, artifact: ArtifactRef | undefined,
  key: string, includeTeam?: boolean) => Promise<{ snapshot?: TraceEvidence; trajectory: EvaluationEvidence; reader: EvaluationEvidenceReader } | undefined>;

export type CaseProgressUpdate = (change: {
  phase?: OrdinaryCaseExecution['phase'];
  traceId?: string;
  actualOutput?: string;
  sourceTrial?: ArtifactRef;
  traceUnavailable?: boolean;
  result?: CaseResult;
  evaluator?: EvaluatorRef;
  state?: 'running' | 'scored' | 'unscored' | 'failed';
}) => Promise<void>;

export type ExperimentTraceSource = Pick<ObservedExecution, 'traceId' | 'traceRevision' | 'agentName' | 'framework' | 'platform'>;

export interface ExperimentServiceDependencies {
  records: ExperimentRecords;
  datasets: DatasetService;
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators;
  evidence: ExperimentEvidence;
  comparisonTraces?: ExperimentComparisonTraceReader;
  readTraceSources?(context: WorkspaceContext, traceIds: readonly string[]): Promise<readonly ExperimentTraceSource[]>;
  scoreWatchCase?: ScoreExperimentWatchCase;
  runtimes: readonly ExperimentExecutor[];
  agentVersions?: Pick<AgentEvaluationVersionService, 'listVersions'>;
  listDeviceExecutionTargets?: ExperimentService['listDeviceExecutionTargets'];
  reporter: ErrorReporter;
  instanceId: string;
  leaseMs: number;
}
