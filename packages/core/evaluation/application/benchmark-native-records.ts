import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ExperimentBaselinePoint } from '../interfaces/experiment-service';
import type {
  BenchmarkArtifact, BenchmarkCaseResult, BenchmarkEnvironment, BenchmarkExperiment, BenchmarkManifest, BenchmarkNormalizedResult,
} from '../interfaces/benchmark-service';

export interface NativeBenchmarkExperiment {
  experiment: BenchmarkExperiment;
  manifest: BenchmarkManifest;
  runId?: string;
  startKey?: string;
  cancelled?: boolean;
}

export interface SavedBenchmarkArtifact {
  descriptor: BenchmarkArtifact;
  ref?: ArtifactRef;
}

export interface NativeBenchmarkCase {
  result: BenchmarkCaseResult;
  executionArtifacts: SavedBenchmarkArtifact[];
  evaluationArtifacts: SavedBenchmarkArtifact[];
  executionReceipt?: { hash: string; status: 'submitted' | 'execution_failed' | 'submission_invalid' };
  evaluationReceipt?: { hash: string; result: BenchmarkNormalizedResult };
  executionDeadline?: number;
  deviceDelivery?: { attempt: number; digest: string; acknowledgedAt?: number };
  evaluationDeadline?: number;
  dispatchAttempts?: number;
  dispatchAccepted?: boolean;
  dispatchTicket?: string;
  availableAt: number;
}

export interface BenchmarkCaseLocator {
  context: WorkspaceContext;
  id: string;
  experimentId: string;
  clientId: string;
}

export interface NativeBenchmarkRecords {
  create(context: WorkspaceContext, row: NativeBenchmarkExperiment, key: string, hash: string, cases: readonly NativeBenchmarkCase[]): Promise<NativeBenchmarkExperiment>;
  getExperiment(context: WorkspaceContext, id: string): Promise<NativeBenchmarkExperiment>;
  list(context: WorkspaceContext, ids?: readonly string[]): Promise<NativeBenchmarkExperiment[]>;
  baseline(context: WorkspaceContext, experiment: BenchmarkExperiment): Promise<ExperimentBaselinePoint[]>;
  listCases(context: WorkspaceContext, id: string): Promise<NativeBenchmarkCase[]>;
  changeExperiment<T>(context: WorkspaceContext, id: string, change: (row: NativeBenchmarkExperiment, cases: NativeBenchmarkCase[]) =>
    { value: T; added?: NativeBenchmarkCase[] }): Promise<T>;
  createPreparation(context: WorkspaceContext, preparation: BenchmarkEnvironment, requestHash: string): Promise<BenchmarkEnvironment>;
  getPreparation(context: WorkspaceContext, id: string): Promise<BenchmarkEnvironment>;
  lookup(projectId: string, kind: 'execution' | 'evaluation', resourceId: string, requestId?: string): Promise<BenchmarkCaseLocator | undefined>;
  recordPoll(context: WorkspaceContext, clientId: string): Promise<void>;
  refreshDevices(context: WorkspaceContext, devices: readonly { clientId: string; ownerId: string }[]): Promise<void>;
  activeDevices(context: WorkspaceContext): Promise<Set<string>>;
  readySocketClients(context: WorkspaceContext, clientIds: readonly string[], at: number): Promise<readonly string[]>;
  claimExecution<T>(context: WorkspaceContext, clientId: string, delivery: 'legacy' | 'socket', at: number,
    claim: (row: NativeBenchmarkCase, experiment: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator) => T): Promise<T | undefined>;
  due(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  getCase(locator: BenchmarkCaseLocator): Promise<NativeBenchmarkCase>;
  changeCase<T>(locator: BenchmarkCaseLocator, change: (row: NativeBenchmarkCase) => T): Promise<T>;
}
