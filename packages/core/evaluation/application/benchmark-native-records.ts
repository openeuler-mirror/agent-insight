import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { CaseResult, ExperimentBaselinePoint } from '../interfaces/experiment-service';
import type { EvaluationValue } from '../interfaces/evaluation-service';
import type { PinnedTrajectoryEvaluator } from './trajectory-custom-evaluators';
import type {
  BenchmarkArtifact, BenchmarkCaseResult, BenchmarkEnvironment, BenchmarkExperiment, BenchmarkManifest, BenchmarkNormalizedResult,
} from '../interfaces/benchmark-service';

export interface NativeBenchmarkExperiment {
  experiment: BenchmarkExperiment;
  manifest: BenchmarkManifest;
  runId?: string;
  startKey?: string;
  cancelled?: boolean;
  pinnedAdditionalEvaluators?: readonly PinnedTrajectoryEvaluator[];
}

export interface SavedBenchmarkArtifact {
  descriptor: BenchmarkArtifact;
  ref?: ArtifactRef;
}

export interface HarborJob {
  id: string;
  bundle: ArtifactRef;
  runIds: string[];
  timeoutSeconds: number;
  taskMaxExtractedBytes?: number;
  progress?: { startedAt: number; completedTrials: number };
  recoveryCount?: number;
  recovery?: { ticket: string; expiresAt: number };
  finish?: 'succeeded' | 'failed' | 'cancelled';
}

export interface NativeBenchmarkCase {
  result: BenchmarkCaseResult;
  executionArtifacts: SavedBenchmarkArtifact[];
  evaluationArtifacts: SavedBenchmarkArtifact[];
  executionReceipt?: { hash: string; status: 'submitted' | 'execution_failed' | 'submission_invalid'; evaluationRunId?: string };
  evaluationReceipt?: { hash: string; result: BenchmarkNormalizedResult };
  executionDeadline?: number;
  deviceDelivery?: { attempt: number; digest: string; acknowledgedAt?: number; leaseExpiresAt?: number };
  harborAnchorId?: string;
  harborJob?: HarborJob;
  superseded?: boolean;
  retryKey?: string;
  harborEvaluationRetries?: Record<string, string>;
  additionalEvaluation?: {
    state: 'pending' | 'completed' | 'cancelled';
    traceDeadline: number;
    results: CaseResult[];
    ticket?: string;
    evidence?: { artifact: ArtifactRef; output?: EvaluationValue };
  };
  evaluationDeadline?: number;
  dispatchAttempts?: number;
  dispatchAccepted?: boolean;
  dispatchTicket?: string;
  dispatchLeaseExpiresAt?: number;
  availableAt: number;
}

export function harborExecutionExpires(row: NativeBenchmarkCase) {
  return Math.min(row.executionDeadline ?? 0, row.deviceDelivery?.leaseExpiresAt ?? Infinity);
}

export interface BenchmarkCaseLocator {
  context: WorkspaceContext;
  id: string;
  experimentId: string;
  clientId: string;
}

export interface NativeBenchmarkRecords {
  create(context: WorkspaceContext, row: NativeBenchmarkExperiment, key: string, hash: string, cases: readonly NativeBenchmarkCase[]): Promise<NativeBenchmarkExperiment>;
  created?(context: WorkspaceContext, key: string, hash: string): Promise<NativeBenchmarkExperiment | undefined>;
  getExperiment(context: WorkspaceContext, id: string): Promise<NativeBenchmarkExperiment>;
  list(context: WorkspaceContext, ids?: readonly string[]): Promise<NativeBenchmarkExperiment[]>;
  baseline(context: WorkspaceContext, experiment: BenchmarkExperiment): Promise<ExperimentBaselinePoint[]>;
  listCases(context: WorkspaceContext, id: string): Promise<NativeBenchmarkCase[]>;
  changeExperiment<T>(context: WorkspaceContext, id: string, change: (row: NativeBenchmarkExperiment, cases: NativeBenchmarkCase[], at: number) =>
    { value: T; added?: NativeBenchmarkCase[] }): Promise<T>;
  createPreparation(context: WorkspaceContext, preparation: BenchmarkEnvironment, requestHash: string): Promise<BenchmarkEnvironment>;
  getPreparation(context: WorkspaceContext, id: string): Promise<BenchmarkEnvironment>;
  lookup(projectId: string, kind: 'execution' | 'evaluation', resourceId: string, requestId?: string): Promise<BenchmarkCaseLocator | undefined>;
  recordPoll(context: WorkspaceContext, clientId: string, harbor?: boolean): Promise<void>;
  refreshDevices(context: WorkspaceContext, devices: readonly { clientId: string; ownerId: string }[]): Promise<void>;
  activeDevices(context: WorkspaceContext, harbor?: boolean): Promise<Set<string>>;
  readySocketClients(context: WorkspaceContext, clientIds: readonly string[], at: number, harbor?: boolean): Promise<readonly string[]>;
  claimExecution<T>(context: WorkspaceContext, clientId: string, delivery: 'socket' | 'harbor', at: number,
    claim: (row: NativeBenchmarkCase, experiment: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator, at: number) => T): Promise<T | undefined>;
  due(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  dueHarbor(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  dueAdditional?(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  getCase(locator: BenchmarkCaseLocator): Promise<NativeBenchmarkCase>;
  changeCase<T>(locator: BenchmarkCaseLocator, change: (row: NativeBenchmarkCase, at: number) => T): Promise<T>;
}
