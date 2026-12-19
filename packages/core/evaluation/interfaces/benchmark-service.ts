import type { BenchmarkDeviceCommand, BenchmarkDeviceDelivery } from '../../foundation/device-protocol/benchmark-execution';
import type { DeviceCommandLane, DeviceSocketState } from '../../foundation/device-protocol/schemas/socket';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactUploadMetadata, ArtifactUploadReceipt, ArtifactUploadTarget } from '../../foundation/storage/interfaces/artifacts/upload';
import type { DatasetCase, DatasetValue, DatasetVersion } from './dataset-service';
import type { EvaluationAsset, EvaluatorRef } from './evaluation-service';
import type { CaseResult, ExperimentBaselinePoint, ExperimentListSummary, ExperimentState } from './experiment-service';
import type {
  FrozenReliabilityConfig, ReliabilityCatalog, ReliabilityEvidence, ReliabilitySelection, ReliabilitySummary,
} from './harbor-benchmark';
import type { ExperimentManagedResult } from './experiment-feedback-service';

export interface BenchmarkDefinition {
  adapterKey: string;
  evaluatorKey: string;
  displayName: string;
  status: string;
  supportsAdditionalEvaluators?: boolean;
  uniformAgentTimeoutSeconds?: number;
  mixedAgentTimeouts?: boolean;
}

export interface BenchmarkDataset extends Omit<DatasetVersion, 'datasetKind' | 'cases'> {
  datasetKind: 'benchmark';
  readOnly: true;
  benchmark: BenchmarkDefinition;
  cases: (DatasetCase & { externalCaseId: string })[];
}

export interface BenchmarkAgentOptions {
  version?: 2;
  runtimeKey: string;
  definitionDigest: string;
  values: Record<string, DatasetValue>;
}

export interface BenchmarkSkillRef {
  name: string;
  version: number;
}

export interface BenchmarkSelection {
  agentSkill?: BenchmarkSkillRef & { compare: boolean; groups?: { control: number | null; skill: number | null } };
  clientId: string;
  platform: string;
  agent: string;
  model: string;
  timeoutSeconds?: number;
  concurrency: number;
  caseIds: string[];
  agentOptions?: BenchmarkAgentOptions;
  reliability?: ReliabilitySelection | FrozenReliabilityConfig;
}

export interface PreparationReference {
  taskId: string;
  contextDigest: string;
}

export type BenchmarkPreparation = { requestId: string } & (
  | { sourceExperimentId: string }
  | { mode: 'generate' | 'skill-ab' | 'trigger'; datasetId: string; datasetRevision?: string; datasetDigest?: string } & BenchmarkSelection
);

export interface BenchmarkEnvironment extends PreparationReference {
  state: 'checking' | 'preparing' | 'ready' | 'needs_action' | 'failed';
  phase?: 'queued' | 'checking';
  message: string;
  issues: { code: string; message: string }[];
}

export interface BenchmarkPlan extends BenchmarkSelection {
  agentLabel?: string;
  mode: 'benchmark';
  dataset: EvaluationAsset;
  adapterKey: string;
  evaluatorKey: string;
  executionProfileDigest?: string;
  environment?: PreparationReference;
  additionalEvaluators?: EvaluatorRef[];
}

export interface BenchmarkDraft {
  name: string;
  plan: BenchmarkPlan;
}

export interface BenchmarkExperiment extends BenchmarkDraft {
  id: string;
  createdAt: string;
  state: ExperimentState;
  listSummary?: ExperimentListSummary;
}

export interface BenchmarkTarget {
  supportsAgentSkill?: boolean;
  supportsSkillGroups?: boolean;
  clientId: string;
  name: string;
  hostname: string | null;
  platform: string;
  agents: string[];
  models: string[];
  agentModels?: Record<string, string[]>;
  ready: boolean;
  canPrepare: boolean;
  unavailableReasons: string[];
  missingCapabilities: string[];
  parameterDefinitions: {
    runtimeKey: string;
    displayName: string;
    definitionDigest: string;
    targets: { platform: string; agent: string }[];
    parameters: {
      key: string; label: string; type: 'integer' | 'number' | 'string' | 'boolean' | 'enum';
      required?: boolean; default?: string | number | boolean;
    }[];
    presets: { key: string; label: string; values: Record<string, DatasetValue> }[];
  }[];
}

export interface BenchmarkFaultMode {
  id: string;
  name: string;
  nameEn?: string;
  description: string;
  supportedPlatforms: string[];
  parameters: { key: string; label: string; type: 'integer' | 'number' | 'string' | 'boolean'; required?: boolean; min?: number; max?: number; unit?: string }[];
  submodes: { id: string; name: string; description: string }[];
}

export interface SkillBenchmarkGeneration {
  version: number;
  includeRouting: boolean;
  includeOutcome: boolean;
  routingCount: number;
}

interface GeneratedBenchmarkSample {
  id: string;
  query: string;
}

export interface SkillBenchmarkSamples {
  skill: { id: string; name: string; version: number };
  generator_skills: string[];
  created: { routing: GeneratedBenchmarkSample[]; outcome: GeneratedBenchmarkSample[] };
  skipped: { routingDuplicates: string[]; outcomeAlreadyExists: boolean };
  inventory: { routingCount: number; outcomeCount: number };
}

export const benchmarkCaseStates = [
  'pending', 'dispatching', 'dispatch_unknown', 'running_agent', 'collecting', 'uploading', 'cleaning',
  'submitted', 'evaluated', 'evaluation_failed', 'submission_invalid', 'execution_failed', 'dispatch_failed', 'blocked', 'cancelled',
] as const;
export type BenchmarkCaseState = typeof benchmarkCaseStates[number];
export type BenchmarkVerdict = 'pass' | 'warn' | 'fail' | 'unknown';

export interface BenchmarkArtifact {
  artifactId: string;
  name: string;
  mediaType: string;
  sha256: string;
  sizeBytes: number;
  kind?: string;
  evidenceSource?: string | null;
}

export interface BenchmarkArtifactContent {
  artifact: BenchmarkArtifact;
  bytes: Uint8Array;
}

export interface BenchmarkCaseResult {
  caseId: string;
  datasetCaseId?: string;
  skillGroup?: 'control' | 'skill';
  externalCaseId: string | null;
  instruction?: string;
  canRerun?: boolean;
  canDelete?: boolean;
  canRetryEvaluation?: boolean;
  reliability?: { condition: string; class: string | null; repeat: number; evidence: ReliabilityEvidence | null } | null;
  trialStarted?: boolean;
  scoringStartedAt?: number;
  additionalEvaluation?: { state: 'pending' | 'completed' | 'cancelled'; resultCount: number };
  agentIssue?: 'tool_timeout' | 'interrupted';
  cancelledFrom?: BenchmarkCaseState;
  timing?: { startedAt: number; stageStartedAt: number; finishedAt?: number };
  traceStatus?: import('../../foundation/device-protocol/benchmark-execution').HarborTraceFailure | 'awaiting_jiuwen' | 'queued';
  metricDefinitions?: DatasetValue;
  runStatus: BenchmarkCaseState;
  outcome: BenchmarkVerdict | null;
  score: number | null;
  summary: string | null;
  primaryMetric: { key: string; value: number | boolean | null } | null;
  nativeMetrics: DatasetValue;
  execution: { runId: string; submissionSource: string | null; traceId: string | null };
  submissions: BenchmarkArtifact[];
  evaluation: { evaluationId: string; status: string } | null;
  evidenceArtifacts: BenchmarkArtifact[];
  failure: { code: string; message: string | null } | null;
}

export interface BenchmarkReportFilter {
  page?: number;
  pageSize?: number;
  status?: BenchmarkCaseState;
  verdict?: BenchmarkVerdict;
  caseId?: string;
  condition?: string;
  class?: string;
}

export interface BenchmarkReport {
  experimentId: string;
  status: ExperimentState;
  benchmark: { key: string; displayName: string; evaluatorKey: string };
  progress: { total: number; completed: number; pending: number; coverageRate: number };
  traceLinksPending?: boolean;
  outcomes: Record<BenchmarkVerdict, number>;
  metrics: {
    primary: { key: string; value: number | null; numerator: number; denominator: number } | null;
    averageScore: { value: number | null; count: number };
  };
  reliability?: ReliabilitySummary | null;
  agentSkill?: { name: string; version: number; contentSha256?: string;
    groups: { group: 'control' | 'skill'; scored: number; mean: number | null;
      snapshot?: { version: number; contentSha256: string } | null }[];
    pairs: number; delta: number | null };
  cases: BenchmarkCaseResult[];
  pagination: { page: number; pageSize: number; total: number };
}

export interface BenchmarkExperimentOverview {
  experiment: BenchmarkExperiment;
  job?: { id: string; state: Exclude<ExperimentState, 'draft'>; completedCases: number; totalCases: number };
  results: BenchmarkExperimentResult[];
  cancellationPending?: boolean;
  traceLinksPending?: boolean;
  baselineTrend?: readonly ExperimentBaselinePoint[];
}

export type BenchmarkExperimentResult = CaseResult &
  Partial<Pick<ExperimentManagedResult, 'id' | 'humanScore' | 'humanReason' | 'humanBy' | 'humanAt'>>;

export interface BenchmarkService {
  readonly callbacks?: BenchmarkCallbackService;
  readonly deviceSocket?: BenchmarkDeviceSocket;
  dataset(context: WorkspaceContext, revision?: string, id?: string): Promise<BenchmarkDataset>;
  listDatasets?(context: WorkspaceContext): Promise<Omit<BenchmarkDataset, 'cases' | 'fields'>[]>;
  recognizesDataset(id: string, context: WorkspaceContext): boolean | Promise<boolean>;
  recognizesExperiment(id: string): boolean;
  targets(context: WorkspaceContext, datasetId: string, revision: string): Promise<{ benchmarkKey: string; items: BenchmarkTarget[] }>;
  prepare(context: WorkspaceContext, input: BenchmarkPreparation): Promise<BenchmarkEnvironment | { state: 'skipped' }>;
  preparation(context: WorkspaceContext, id: string): Promise<BenchmarkEnvironment>;
  create(context: WorkspaceContext, draft: BenchmarkDraft, key: string): Promise<BenchmarkExperiment>;
  listExperiments(context: WorkspaceContext, ids?: readonly string[], skill?: BenchmarkSkillRef): Promise<BenchmarkExperiment[]>;
  start(context: WorkspaceContext, id: string, key: string): Promise<{ id: string }>;
  overview(context: WorkspaceContext, id: string, options?: { readonly includeBaseline?: boolean }): Promise<BenchmarkExperimentOverview>;
  cancel(context: WorkspaceContext, id: string): Promise<BenchmarkExperimentOverview>;
  rename?(context: WorkspaceContext, id: string, name: string): Promise<{ name: string }>;
  remove?(context: WorkspaceContext, id: string): Promise<{ deleted: true; cancellationPending: boolean }>;
  removeCase?(context: WorkspaceContext, id: string, caseId: string): Promise<{ deleted: true; experimentDeleted: boolean }>;
  copy(context: WorkspaceContext, id: string, environment: PreparationReference | undefined, key: string): Promise<{ id: string; runId: string }>;
  report(context: WorkspaceContext, id: string, filter: BenchmarkReportFilter): Promise<BenchmarkReport>;
  artifact(context: WorkspaceContext, id: string, evaluationId?: string): Promise<BenchmarkArtifactContent>;
  reliabilityCatalog?(context: WorkspaceContext): Promise<ReliabilityCatalog>;
  faultModes(context: WorkspaceContext, platform?: string): Promise<{ registryVersion: string; items: BenchmarkFaultMode[] }>;
  generateSkillSamples(context: WorkspaceContext, name: string, input: SkillBenchmarkGeneration): Promise<SkillBenchmarkSamples>;
}

export interface BenchmarkDeviceSocket {
  register(context: WorkspaceContext, clientId: string, harbor?: boolean, preparation?: boolean): Promise<void>;
  unregister(context: WorkspaceContext, clientId: string): Promise<void>;
  refresh(context: WorkspaceContext, devices: readonly { clientId: string; ownerId: string }[]): Promise<void>;
  readyClients(context: WorkspaceContext, clientIds: readonly string[], harbor?: boolean, preparation?: boolean, parallel?: boolean): Promise<readonly string[]>;
  claim(context: WorkspaceContext, clientId: string, harbor?: boolean, canPrepare?: boolean, lane?: DeviceCommandLane): Promise<BenchmarkDeviceCommand | null>;
  acknowledge(context: WorkspaceContext, clientId: string, messageId: string, input: { attempt: number; receivedDigest: string }):
    Promise<{ state: DeviceSocketState }>;
  progress(context: WorkspaceContext, clientId: string, messageId: string, input: { attempt: number; progress: BenchmarkCallbackProgress }):
    Promise<{ state: DeviceSocketState }>;
  complete(context: WorkspaceContext, clientId: string, messageId: string, input: { attempt: number; result: BenchmarkExecutionCompletion }):
    Promise<{ state: DeviceSocketState }>;
}

export const benchmarkExecutionStages = ['preparing', 'agent_running', 'collecting', 'uploading', 'cleaning'] as const;
export const benchmarkEvaluationStages = [
  'downloading_artifacts', 'preparing_runtime', 'resolving_image', 'running_harness', 'collecting_evidence', 'uploading_evidence', 'cleaning',
] as const;
export type BenchmarkCallbackKind = 'execution' | 'evaluation';

interface BenchmarkProgressFields {
  message?: string;
  elapsedSeconds?: number;
}

interface BenchmarkExecutionProgressFields extends BenchmarkProgressFields {
  traceId?: string;
  harborTraceStatus?: 'accepted' | 'upload_failed';
  stageStartedAt?: string;
  stageDeadlineAt?: string;
}

export type BenchmarkCallbackProgress = {
  occurredAt: string;
} & (
  | { kind: 'execution'; stage: typeof benchmarkExecutionStages[number]; progress?: BenchmarkExecutionProgressFields }
  | { kind: 'evaluation'; stage: typeof benchmarkEvaluationStages[number]; progress?: BenchmarkProgressFields }
);

interface BenchmarkCallbackFailure {
  code: string;
  message: string;
}

export interface BenchmarkExecutionCompletion {
  kind: 'execution';
  status: 'succeeded' | 'failed';
  artifacts: { artifactId: string; name: string; sha256: string }[];
  runFacts: Record<string, DatasetValue>;
  cleanup: Record<string, DatasetValue>;
  error?: BenchmarkCallbackFailure;
}

export interface BenchmarkEvaluationCompletion {
  status: 'completed' | 'submission_invalid' | 'failed';
  rawResult: DatasetValue;
  evidenceArtifactIds: string[];
  runtimeFacts: DatasetValue;
  cleanup: DatasetValue;
  error?: BenchmarkCallbackFailure & { retryable: boolean };
}

export interface BenchmarkArtifactUpload {
  resourceId?: string;
  name: string;
  mediaType: string;
  sha256: string;
  kind?: string;
  bytes: Uint8Array;
}

export type BenchmarkArtifactReceipt = ArtifactUploadReceipt;

export interface BenchmarkCallbackContext {
  projectId: string;
  kind: BenchmarkCallbackKind;
  resourceId: string;
  requestId?: string;
  harborAnchorId?: string;
  dispatchTicket?: string;
}

export interface BenchmarkNormalizedResult {
  status: 'done' | 'failed';
  verdict: BenchmarkVerdict;
  summary: string;
  score: number | null;
  primaryMetric: { key: string; value: number | boolean | null; aggregation: 'boolean-rate' | 'mean' };
  points: [];
  evidence: { artifactIds: string[]; cleanup: DatasetValue };
  nativeMetrics: DatasetValue;
  errorMessage?: string;
}

export interface BenchmarkCallbackService {
  authenticate(input: { projectId: string; kind: BenchmarkCallbackKind; credential?: string; resourceId?: string }): Promise<BenchmarkCallbackContext>;
  progress(context: BenchmarkCallbackContext, progress: BenchmarkCallbackProgress): Promise<{ accepted: true; desiredState: 'continue' }>;
  completeExecution(context: BenchmarkCallbackContext, input: BenchmarkExecutionCompletion):
    Promise<{ accepted: true; status: string; evaluationRunId?: string }>;
  completeEvaluation(context: BenchmarkCallbackContext, input: BenchmarkEvaluationCompletion): Promise<{
    accepted: true; evaluationStatus: string; normalizationStatus: 'completed'; normalizedResult: BenchmarkNormalizedResult;
  }>;
  upload(context: BenchmarkCallbackContext, file: BenchmarkArtifactUpload): Promise<BenchmarkArtifactReceipt>;
  download?(context: BenchmarkCallbackContext, artifactId: string): Promise<BenchmarkArtifactContent>;
}

export interface BenchmarkArtifactAdmission {
  authenticate: BenchmarkCallbackService['authenticate'];
  prepareUpload(context: BenchmarkCallbackContext, file: ArtifactUploadMetadata, kind?: string): Promise<ArtifactUploadTarget>;
}

/** A run scoped to a registered device. Private evaluator inputs stay on the platform. */
export type BenchmarkDeviceJob = BenchmarkDeviceDelivery;

export interface BenchmarkEvaluationDispatch {
  projectId: string;
  evaluationId: string;
  executionRunId: string;
  experimentId: string;
  caseId: string;
  datasetContentHash: string;
  adapterKey: string;
  evaluatorKey: string;
  timeoutSeconds: number;
  artifacts: BenchmarkArtifact[];
  payload: DatasetValue;
  agentModel: string;
  callbackToken: string;
}

export interface BenchmarkManifest {
  uniformAgentTimeoutSeconds?: number | null;
  mixedAgentTimeouts?: boolean;
  id: string;
  name: string;
  revision: string;
  createdAt: string;
  adapterKey: string;
  evaluatorKey: string;
  requiredArtifacts: string[];
  cases: {
    id: string;
    externalCaseId: string;
    input: string;
    executionPayload: DatasetValue;
    evaluationPayload: DatasetValue;
  }[];
}

export interface BenchmarkScoringEnvelope extends Omit<BenchmarkEvaluationDispatch, 'callbackToken'> {
  version: 1;
  callback: { url: string; token: string };
}

export interface BenchmarkEvaluatorAdmissionService {
  validate(input: unknown): BenchmarkScoringEnvelope;
  admit(job: BenchmarkScoringEnvelope, digest: string): Promise<boolean>;
  stop(): void;
}
