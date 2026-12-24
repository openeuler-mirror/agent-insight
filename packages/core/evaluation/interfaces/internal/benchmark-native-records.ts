import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { HarborPreparationInput } from '../../../foundation/device-protocol/benchmark-execution';
import type { CaseResult, ExperimentBaselinePoint } from '../experiment-service';
import type { EvaluationValue } from '../evaluation-service';
import type { PinnedTrajectoryEvaluator } from './trajectory-custom-evaluators';
import type { SavedScore, StoredComment } from './experiment-feedback';
import type {
  BenchmarkArtifact, BenchmarkCaseResult, BenchmarkEnvironment, BenchmarkExperiment, BenchmarkManifest,
  BenchmarkNormalizedResult, BenchmarkSkillRef,
} from '../benchmark-service';
import type { HarborSkillBinding, ReliabilityEvidence } from '../harbor-benchmark';

export interface NativeBenchmarkExperiment {
  pinnedAgentSkill?: HarborSkillBinding;
  experiment: BenchmarkExperiment;
  manifest: BenchmarkManifest;
  runId?: string;
  startKey?: string;
  cancelled?: boolean;
  deletedAt?: string;
  legacyHistoryVersion?: number;
  feedback?: { comments: StoredComment[]; scores: Record<string, SavedScore> };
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
  deferredTrace?: true;
  reliability?: true;
  selection?: { agent: string; model: string; platform?: string };
  taskMaxExtractedBytes?: number;
  progress?: { startedAt: number; completedTrials: number };
  recoveryCount?: number;
  recoveryDeadline?: number;
  recovery?: { ticket: string; expiresAt: number };
  finish?: 'succeeded' | 'failed' | 'cancelled';
  stopConfirmed?: boolean;
}

export interface NativeBenchmarkCase {
  result: BenchmarkCaseResult;
  datasetCaseId?: string;
  reliability?: { condition: string; perturbTools: string[]; maxInjections: number; repeat: number; catalogVersion: string };
  reliabilityEvidence?: ReliabilityEvidence;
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
  /** Legacy entries use a digest of [resultId, key] and store only the retry ID. */
  harborEvaluationRetries?: Record<string, string | { resultId: string; id: string }>;
  enterpriseTrace?: { sessionId: string; requestId: string };
  additionalEvaluation?: {
    state: 'pending' | 'completed' | 'cancelled';
    startedAt?: number;
    finishedAt?: number;
    traceDeadline: number;
    traceOnly?: boolean;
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

export interface NativeHarborPreparation {
  clientId: string;
  input: HarborPreparationInput;
  expiresAt: number;
  attempt?: number;
  offeredUntil?: number;
  digest?: string;
  acknowledged?: boolean;
}

export interface NativePreparationRecord {
  preparation: BenchmarkEnvironment;
  requestHash: string;
  harbor?: NativeHarborPreparation;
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
  list(context: WorkspaceContext, ids?: readonly string[], skill?: BenchmarkSkillRef): Promise<NativeBenchmarkExperiment[]>;
  baseline(context: WorkspaceContext, experiment: BenchmarkExperiment): Promise<ExperimentBaselinePoint[]>;
  listCases(context: WorkspaceContext, id: string): Promise<NativeBenchmarkCase[]>;
  changeExperiment<T>(context: WorkspaceContext, id: string, change: (row: NativeBenchmarkExperiment, cases: NativeBenchmarkCase[], at: number) =>
    { value: T; added?: NativeBenchmarkCase[] }): Promise<T>;
  createPreparation(context: WorkspaceContext, preparation: BenchmarkEnvironment, requestHash: string,
    harbor?: NativeHarborPreparation): Promise<BenchmarkEnvironment>;
  getPreparation(context: WorkspaceContext, id: string): Promise<BenchmarkEnvironment>;
  readyHarborPreparations?(context: WorkspaceContext, ids: readonly string[]): Promise<string[]>;
  pendingHarborPreparation?(context: WorkspaceContext, clientId: string): Promise<string | undefined>;
  changeHarborPreparation?<T>(context: WorkspaceContext, id: string, change: (record: NativePreparationRecord, at: number) => T): Promise<T>;
  lookup(projectId: string, kind: 'execution' | 'evaluation', resourceId: string, requestId?: string): Promise<BenchmarkCaseLocator | undefined>;
  recordPoll(context: WorkspaceContext, clientId: string, harbor?: boolean, preparation?: boolean): Promise<void>;
  removeDevice(context: WorkspaceContext, clientId: string): Promise<void>;
  refreshDevices(context: WorkspaceContext, devices: readonly { clientId: string; ownerId: string }[]): Promise<void>;
  activeDevices(context: WorkspaceContext, harbor?: boolean, preparation?: boolean): Promise<Set<string>>;
  readySocketClients(context: WorkspaceContext, clientIds: readonly string[], at: number, harbor?: boolean, parallel?: boolean): Promise<readonly string[]>;
  claimExecution<T>(context: WorkspaceContext, clientId: string, delivery: 'socket' | 'harbor', at: number,
    claim: (row: NativeBenchmarkCase, experiment: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator, at: number) => T, parallel?: boolean): Promise<T | undefined>;
  due(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  dueHarbor(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  dueAdditional?(projectId: string): Promise<BenchmarkCaseLocator | undefined>;
  getCase(locator: BenchmarkCaseLocator): Promise<NativeBenchmarkCase>;
  changeCase<T>(locator: BenchmarkCaseLocator, change: (row: NativeBenchmarkCase, at: number) => T): Promise<T>;
}
