import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { benchmarkError } from '../validation/benchmark-input';
import {
  benchmarkEvaluationStages, benchmarkExecutionStages,
  type BenchmarkArtifact, type BenchmarkArtifactContent, type BenchmarkArtifactReceipt, type BenchmarkCallbackContext,
  type BenchmarkCallbackKind, type BenchmarkCallbackProgress, type BenchmarkCallbackService, type BenchmarkCaseResult,
  type BenchmarkNormalizedResult,
} from '../interfaces/benchmark-service';

export interface BenchmarkCallbackMockConfig {
  projectId: string;
  deviceSecret: string;
  evaluationSecret: string;
}

interface CallbackScope {
  owner: string;
  projectId: string;
  cancelled: () => boolean;
}

interface RecordState {
  scope: CallbackScope;
  result: BenchmarkCaseResult;
  evaluationId?: string;
  executionProgress?: BenchmarkCallbackProgress;
  evaluationProgress?: BenchmarkCallbackProgress;
  executionReceipt?: { digest: string; status: string };
  evaluationReceipt?: { digest: string; result: BenchmarkNormalizedResult };
  executionArtifacts: Map<string, BenchmarkArtifactContent>;
  evaluationArtifacts: Map<string, BenchmarkArtifactContent>;
  uploadBytes: number;
}

const deviceStages = {
  preparing: 'running_agent', agent_running: 'running_agent', collecting: 'collecting', uploading: 'uploading', cleaning: 'cleaning',
} as const;
const caseStageOrder = ['pending', 'running_agent', 'collecting', 'uploading', 'cleaning'];
const accepted = { accepted: true, desiredState: 'continue' } as const;

export function benchmarkSha256(value: string | Uint8Array) {
  return 'sha256:' + createHash('sha256').update(value).digest('hex');
}

export function canonicalBenchmarkJson(value: unknown) {
  return JSON.stringify(value, (_, part) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([left], [right]) => left.localeCompare(right)))
      : part);
}

function unauthorized() {
  return benchmarkError('BENCHMARK_CALLBACK_UNAUTHENTICATED', 'unauthenticated', 'Provide a valid Benchmark callback credential.');
}

function wrongResource() {
  return benchmarkError('BENCHMARK_CALLBACK_FORBIDDEN', 'forbidden', 'The credential is scoped to another Benchmark resource.');
}

function missing() {
  return benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark callback resource not found.');
}

function conflict() {
  return benchmarkError('BENCHMARK_CALLBACK_CONFLICT', 'conflict', 'The Benchmark callback conflicts with the recorded state.');
}

function badArtifact() {
  return benchmarkError('BENCHMARK_ARTIFACT_MISMATCH', 'invalid-content', 'The Benchmark artifact content or reference does not match.');
}

function advance(record: RecordState, state: typeof deviceStages[keyof typeof deviceStages]) {
  if (caseStageOrder.indexOf(state) > caseStageOrder.indexOf(record.result.runStatus)) record.result.runStatus = state;
}

function isStale(previous: BenchmarkCallbackProgress | undefined, next: BenchmarkCallbackProgress) {
  if (!previous) return false;
  const stages: readonly string[] = next.kind === 'execution' ? benchmarkExecutionStages : benchmarkEvaluationStages;
  const advancement = stages.indexOf(next.stage) - stages.indexOf(previous.stage);
  return advancement < 0 || advancement === 0 && Date.parse(next.occurredAt) <= Date.parse(previous.occurredAt);
}

function checkTrace(record: RecordState, trace: string | undefined) {
  if (trace && record.result.execution.traceId && trace !== record.result.execution.traceId) throw conflict();
}

function receipt(content: BenchmarkArtifactContent): BenchmarkArtifactReceipt {
  return { artifactId: content.artifact.artifactId, sha256: content.artifact.sha256, size: content.artifact.sizeBytes };
}

function referenced(uploads: Map<string, BenchmarkArtifactContent>, ids: string[]) {
  const byId = new Map([...uploads.values()].map(item => [item.artifact.artifactId, item.artifact]));
  return ids.map(id => {
    const artifact = byId.get(id);
    if (!artifact) throw badArtifact();
    return artifact;
  });
}

export function benchmarkCaseSettled(row: BenchmarkCaseResult) {
  return ['evaluated', 'evaluation_failed', 'submission_invalid', 'execution_failed'].includes(row.runStatus);
}

export function createBenchmarkCallbackMock(config: BenchmarkCallbackMockConfig): BenchmarkCallbackService & {
  register(scope: CallbackScope, row: BenchmarkCaseResult): void;
  readArtifact(owner: string, id: string, evaluationId?: string): BenchmarkArtifactContent;
} {
  if (!config.projectId || config.deviceSecret.length < 24 || config.evaluationSecret.length < 24 ||
      config.deviceSecret === config.evaluationSecret) {
    throw new Error('Use distinct Benchmark callback secrets of at least 24 characters.');
  }
  const executions = new Map<string, RecordState>();
  const evaluations = new Map<string, RecordState>();
  const artifacts = new Map<string, { record: RecordState; content: BenchmarkArtifactContent; kind: BenchmarkCallbackKind }>();

  function state(context: BenchmarkCallbackContext, expected = context.kind) {
    if (context.kind !== expected) throw wrongResource();
    const record = (expected === 'execution' ? executions : evaluations).get(context.resourceId);
    if (!record || record.scope.projectId !== context.projectId) throw missing();
    return record;
  }

  return {
    register(scope, row) {
      executions.set(row.execution.runId, {
        scope, result: row, executionArtifacts: new Map(), evaluationArtifacts: new Map(), uploadBytes: 0,
      });
    },
    async authenticate({ projectId, kind, credential, resourceId: expectedId }) {
      const token = credential && /^([A-Za-z0-9_-]{1,342})\.([A-Za-z0-9_-]{43})$/.exec(credential);
      if (!token || projectId !== config.projectId) throw unauthorized();
      const id = Buffer.from(token[1], 'base64url').toString('utf8');
      if (!id || Buffer.from(id).toString('base64url') !== token[1]) throw unauthorized();
      const configuredSecret = kind === 'execution' ? config.deviceSecret : config.evaluationSecret;
      const expected = createHmac('sha256', configuredSecret).update(JSON.stringify([projectId, kind, id])).digest('base64url');
      if (!timingSafeEqual(Buffer.from(expected), Buffer.from(token[2]))) throw unauthorized();
      if (expectedId && id !== expectedId) throw wrongResource();
      const context = { projectId, kind, resourceId: id };
      state(context);
      return context;
    },
    async progress(context, progress) {
      const record = state(context, progress.kind);
      if (record.scope.cancelled()) throw conflict();
      if (progress.kind === 'execution') {
        if (record.executionReceipt || isStale(record.executionProgress, progress)) return accepted;
        checkTrace(record, progress.progress?.traceId);
        if (progress.progress?.traceId) record.result.execution.traceId = progress.progress.traceId;
        record.executionProgress = progress;
        advance(record, deviceStages[progress.stage]);
      } else {
        if (record.evaluationReceipt || isStale(record.evaluationProgress, progress)) return accepted;
        record.evaluationProgress = progress;
        record.result.evaluation!.status = 'running_evaluator';
      }
      return accepted;
    },
    async completeExecution(context, input) {
      const record = state(context, 'execution');
      const digest = benchmarkSha256(canonicalBenchmarkJson(input));
      const previous = record.executionReceipt;
      if (previous) {
        if (previous.digest !== digest) throw conflict();
        return { accepted: true, status: previous.status, ...(record.evaluationId && { evaluationRunId: record.evaluationId }) };
      }
      if (record.scope.cancelled()) throw conflict();
      const submissions = referenced(record.executionArtifacts, input.artifacts.map(item => item.artifactId));
      if (submissions.some((item, i) => item.name !== input.artifacts[i].name || item.sha256 !== input.artifacts[i].sha256)) {
        throw badArtifact();
      }
      if (input.status === 'succeeded' && !submissions.some(item => item.name === 'submission.txt')) throw badArtifact();
      const trace = typeof input.runFacts.traceId === 'string' ? input.runFacts.traceId : undefined;
      checkTrace(record, trace);

      const status = input.status === 'succeeded' ? 'submitted' : 'execution_failed';
      record.executionReceipt = { digest, status };
      record.result.runStatus = status;
      record.result.submissions = submissions;
      if (trace) record.result.execution.traceId = trace;
      if (input.status === 'succeeded') {
        const evaluationId = 'benchmark-mock-evaluation-' + randomUUID();
        record.evaluationId = evaluationId;
        record.result.evaluation = { evaluationId, status: 'queued' };
        record.result.execution.submissionSource = 'device';
        evaluations.set(evaluationId, record);
      } else {
        record.result.failure = input.error ?? { code: 'BENCHMARK_EXECUTION_FAILED', message: 'Benchmark execution failed.' };
      }
      return { accepted: true, status, ...(record.evaluationId && { evaluationRunId: record.evaluationId }) };
    },
    async completeEvaluation(context, input) {
      const record = state(context, 'evaluation');
      const digest = benchmarkSha256(canonicalBenchmarkJson(input));
      const previous = record.evaluationReceipt;
      if (previous) {
        if (previous.digest !== digest) throw conflict();
        return { accepted: true, evaluationStatus: input.status, normalizationStatus: 'completed', normalizedResult: structuredClone(previous.result) };
      }
      if (record.scope.cancelled()) throw conflict();
      const evidenceArtifacts = referenced(record.evaluationArtifacts, input.evidenceArtifactIds);
      const raw = input.rawResult && typeof input.rawResult === 'object' && !Array.isArray(input.rawResult) ? input.rawResult : {};
      const supplied = raw.score;
      const scored = input.status === 'completed';
      const score = scored && typeof supplied === 'number' && Number.isFinite(supplied) ? supplied : null;
      const verdict = scored && (raw.verdict === 'pass' || raw.verdict === 'warn' || raw.verdict === 'fail') ? raw.verdict :
        scored && score !== null && score > 0 ? 'pass' : 'fail';
      const message = input.error?.message ?? (typeof raw.summary === 'string' ? raw.summary : 'Benchmark Mock evaluator callback');
      const result: BenchmarkNormalizedResult = {
        status: scored ? 'done' : 'failed', verdict, summary: message, score, points: [],
        primaryMetric: { key: 'mock.pass', value: verdict === 'pass', aggregation: 'boolean-rate' },
        evidence: { artifactIds: input.evidenceArtifactIds, cleanup: input.cleanup }, nativeMetrics: input.rawResult,
        ...(input.error && { errorMessage: input.error.message }),
      };
      record.evaluationReceipt = { digest, result };
      record.result.evaluation!.status = input.status;
      record.result.evidenceArtifacts = evidenceArtifacts;
      record.result.runStatus = input.status === 'completed' ? 'evaluated' : input.status === 'failed' ? 'evaluation_failed' : 'submission_invalid';
      record.result.outcome = verdict;
      record.result.score = score;
      record.result.summary = message;
      record.result.primaryMetric = { key: result.primaryMetric.key, value: result.primaryMetric.value };
      record.result.nativeMetrics = input.rawResult;
      record.result.failure = input.error ? { code: input.error.code, message: input.error.message } : null;
      return { accepted: true, evaluationStatus: input.status, normalizationStatus: 'completed', normalizedResult: structuredClone(result) };
    },
    async upload(context, file) {
      const record = state(context);
      if (file.resourceId !== undefined && file.resourceId !== context.resourceId) throw wrongResource();
      const execution = context.kind === 'execution';
      const saved = execution ? record.executionArtifacts : record.evaluationArtifacts;
      if (execution && (file.name !== 'submission.txt' || file.mediaType !== 'text/plain' || !file.bytes.length)) throw badArtifact();
      if (benchmarkSha256(file.bytes) !== file.sha256) throw badArtifact();
      const existing = saved.get(file.name);
      if (existing) {
        if (existing.artifact.sha256 !== file.sha256 || existing.artifact.mediaType !== file.mediaType ||
            existing.artifact.kind !== file.kind) throw conflict();
        return receipt(existing);
      }
      if (record.scope.cancelled() || (execution ? record.executionReceipt : record.evaluationReceipt)) throw conflict();
      if (saved.size >= 32 || record.uploadBytes + file.bytes.byteLength > 16 * 1024 * 1024) {
        throw benchmarkError('BENCHMARK_ARTIFACT_LIMIT', 'payload-too-large', 'Benchmark artifact storage limit exceeded for this case.');
      }
      const artifact: BenchmarkArtifact = {
        artifactId: 'benchmark-mock-artifact-' + randomUUID(), name: file.name, sha256: file.sha256,
        mediaType: file.mediaType, sizeBytes: file.bytes.byteLength,
        ...(!execution && { kind: file.kind, evidenceSource: 'evaluator' }),
      };
      const content = { artifact, bytes: Buffer.from(file.bytes) };
      saved.set(file.name, content);
      artifacts.set(artifact.artifactId, { record, content, kind: context.kind });
      record.uploadBytes += file.bytes.byteLength;
      if (execution) advance(record, 'uploading');
      return receipt(content);
    },
    readArtifact(owner, id, evaluationId) {
      const asset = artifacts.get(id);
      if (!asset || asset.record.scope.owner !== owner) throw missing();
      const { record, content, kind } = asset;
      if (kind === 'execution') {
        if (evaluationId !== undefined || !record.result.submissions.some(item => item.artifactId === id)) throw missing();
      } else if (evaluationId !== record.evaluationId || !record.result.evidenceArtifacts.some(item => item.artifactId === id)) {
        throw missing();
      }
      return { artifact: { ...content.artifact }, bytes: Buffer.from(content.bytes) };
    },
  };
}
