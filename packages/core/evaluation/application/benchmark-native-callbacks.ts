import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactUploadMetadata, ArtifactUploadTarget } from '../../foundation/storage/interfaces/artifacts/upload';
import { persistArtifactUpload } from '../../foundation/storage/runtime/artifact-upload';
import {
  benchmarkEvaluationStages, benchmarkExecutionStages,
  type BenchmarkArtifactContent, type BenchmarkCallbackContext, type BenchmarkCallbackKind, type BenchmarkCallbackService,
  type BenchmarkCallbackProgress, type BenchmarkCaseState, type BenchmarkEvaluationDispatch,
  type BenchmarkExecutionCompletion, type BenchmarkNormalizedResult,
} from '../interfaces/benchmark-service';
import type { DeviceSocketState } from '../../foundation/device-protocol/schemas/socket';
import { benchmarkError } from '../validation/benchmark-input';
import { benchmarkFingerprint, settledBenchmarkCase } from './benchmark';
import type { NativeBenchmarkConfig } from '../interfaces/internal/benchmark-native';
import type {
  BenchmarkCaseLocator, NativeBenchmarkCase, SavedBenchmarkArtifact,
} from '../interfaces/internal/benchmark-native-records';

const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const notFound = () => benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');
const forbidden = () => benchmarkError('BENCHMARK_CALLBACK_FORBIDDEN', 'forbidden', 'The credential is scoped to another Benchmark resource.');
const conflict = () => benchmarkError('BENCHMARK_CALLBACK_CONFLICT', 'conflict', 'The Benchmark callback conflicts with the recorded run state.');
export const staleBenchmarkAttempt = () => benchmarkError('BENCHMARK_DEVICE_ATTEMPT_STALE', 'conflict',
  'The Benchmark delivery attempt is stale or has not been acknowledged.');
const invalidArtifact = () => benchmarkError('BENCHMARK_ARTIFACT_MISMATCH', 'invalid-content', 'The Benchmark artifact content or reference does not match.');
const invalidScore = () => benchmarkError('BENCHMARK_SCORE_INVALID', 'invalid-content', 'The evaluator must submit a verdict and a finite score from 0 to 100.');
const identityPattern = /^(?:br|be)-[a-f0-9-]{36}$/;
const artifactPattern = /^ba-(br-[a-f0-9-]{36})-[a-f0-9-]{36}$/;
const activeExecutionStates: BenchmarkCaseState[] = ['dispatching', 'running_agent', 'collecting', 'uploading', 'cleaning'];
const stageStates = ['running_agent', 'running_agent', 'collecting', 'uploading', 'cleaning'] as const;
const accepted = { accepted: true, desiredState: 'continue' } as const;

function openCase(row: NativeBenchmarkCase, kind: BenchmarkCallbackKind) {
  if (kind === 'execution') {
    if (!activeExecutionStates.includes(row.result.runStatus) || !row.executionDeadline || row.executionDeadline <= Date.now()) throw conflict();
  } else if (row.result.runStatus !== 'submitted' || !row.evaluationDeadline || row.evaluationDeadline <= Date.now()) throw conflict();
}

function trace(row: NativeBenchmarkCase, value?: string) {
  if (!value) return;
  if (!/^[a-f0-9]{32}$/.test(value) || (row.result.execution.traceId && row.result.execution.traceId !== value)) throw conflict();
  row.result.execution.traceId = value;
}

function filesOf(row: NativeBenchmarkCase, kind: BenchmarkCallbackKind) {
  return kind === 'execution' ? row.executionArtifacts : row.evaluationArtifacts;
}

function references(ids: string[], saved: SavedBenchmarkArtifact[]) {
  const files = ids.map(id => saved.find(item => item.ref && item.descriptor.artifactId === id)?.descriptor);
  if (files.some(item => !item)) throw invalidArtifact();
  return files as NonNullable<(typeof files)[number]>[];
}

export function benchmarkDeviceState(row: NativeBenchmarkCase): DeviceSocketState {
  if (row.result.runStatus === 'cancelled') return 'failed';
  if (row.executionReceipt) return row.executionReceipt.status === 'submitted' ? 'processed' : 'failed';
  return settledBenchmarkCase(row.result) ? 'failed' : 'received';
}

export function failBenchmarkExecutionTimeout(row: NativeBenchmarkCase) {
  row.result.runStatus = 'execution_failed';
  row.result.failure = { code: 'BENCHMARK_DEVICE_TIMEOUT', message: 'No device completion was received before the deadline.' };
}

function executionFence(row: NativeBenchmarkCase, attempt?: number) {
  if (attempt === undefined) {
    if (row.deviceDelivery) throw conflict();
  } else if (row.deviceDelivery?.attempt !== attempt || row.deviceDelivery.acknowledgedAt === undefined) {
    throw staleBenchmarkAttempt();
  }
}

export function createNativeBenchmarkCallbacks(config: NativeBenchmarkConfig): BenchmarkCallbackService & {
  token(projectId: string, kind: BenchmarkCallbackKind, id: string): string;
  prepareUpload(context: BenchmarkCallbackContext, file: ArtifactUploadMetadata, kind?: string): Promise<ArtifactUploadTarget>;
  userArtifact(context: WorkspaceContext, artifactId: string, evaluationId?: string): Promise<BenchmarkArtifactContent>;
  download(context: BenchmarkCallbackContext, artifactId: string): Promise<BenchmarkArtifactContent>;
  process(locator: BenchmarkCaseLocator): Promise<void>;
  progressDevice(locator: BenchmarkCaseLocator, attempt: number, progress: BenchmarkCallbackProgress): Promise<DeviceSocketState>;
  completeDevice(locator: BenchmarkCaseLocator, attempt: number, input: BenchmarkExecutionCompletion): Promise<DeviceSocketState>;
} {
  const { records, artifacts } = config;
  function token(projectId: string, kind: BenchmarkCallbackKind, resourceId: string) {
    return resourceId + '.' + createHmac('sha256', config.signingKey).update(JSON.stringify([projectId, kind, resourceId])).digest('base64url');
  }

  async function find(context: BenchmarkCallbackContext): Promise<BenchmarkCaseLocator> {
    const locator = await records.lookup(context.projectId, context.kind, context.resourceId, context.requestId);
    if (!locator) throw notFound();
    return locator;
  }

  async function bytes(context: WorkspaceContext, stored: SavedBenchmarkArtifact): Promise<BenchmarkArtifactContent> {
    if (!stored.ref) throw notFound();
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of await artifacts.read(context, stored.ref)) {
      total += chunk.byteLength;
      if (total > stored.descriptor.sizeBytes) throw invalidArtifact();
      chunks.push(Buffer.from(chunk));
    }
    const content = Buffer.concat(chunks, total);
    if (content.byteLength !== stored.descriptor.sizeBytes || digest(content) !== stored.descriptor.sha256) throw invalidArtifact();
    return { artifact: stored.descriptor, bytes: content };
  }

  async function recordProgress(locator: BenchmarkCaseLocator, progress: BenchmarkCallbackProgress, attempt?: number) {
    return records.changeCase(locator, row => {
      if (progress.kind === 'execution') executionFence(row, attempt);
      if (progress.kind === 'execution' && row.executionReceipt || progress.kind === 'evaluation' && row.evaluationReceipt) return benchmarkDeviceState(row);
      openCase(row, progress.kind);
      if (progress.kind === 'execution') {
        const index = benchmarkExecutionStages.indexOf(progress.stage);
        const next = stageStates[index];
        if (activeExecutionStates.indexOf(next) > activeExecutionStates.indexOf(row.result.runStatus)) row.result.runStatus = next;
        trace(row, progress.progress?.traceId);
      } else if (row.result.evaluation) {
        const stages: readonly string[] = benchmarkEvaluationStages;
        if (stages.indexOf(progress.stage) > stages.indexOf(row.result.evaluation.status)) row.result.evaluation.status = progress.stage;
      }
      return 'received' as const;
    });
  }

  async function recordExecution(locator: BenchmarkCaseLocator, input: BenchmarkExecutionCompletion, attempt?: number) {
    const record = await records.getExperiment(locator.context, locator.experimentId);
    const hash = benchmarkFingerprint(input);
    return records.changeCase(locator, row => {
      executionFence(row, attempt);
      if (row.executionReceipt) {
        if (row.executionReceipt.hash !== hash) throw conflict();
        return { accepted: true as const, status: row.executionReceipt.status,
          ...(row.result.evaluation && { evaluationRunId: row.result.evaluation.evaluationId }) };
      }
      openCase(row, 'execution');
      const uploads = references(input.artifacts.map(item => item.artifactId), row.executionArtifacts);
      if (uploads.some((item, index) => item.name !== input.artifacts[index].name || item.sha256 !== input.artifacts[index].sha256)) {
        throw invalidArtifact();
      }
      trace(row, typeof input.runFacts.traceId === 'string' ? input.runFacts.traceId : undefined);
      const absent = input.status === 'succeeded' && record.manifest.requiredArtifacts.some(name => !uploads.some(item => item.name === name));
      const status = input.status === 'failed' ? 'execution_failed' : absent ? 'submission_invalid' : 'submitted';
      const receipt = { accepted: true as const, status };
      row.executionReceipt = { hash, status };
      row.result.runStatus = status;
      row.result.submissions = uploads;
      if (status !== 'submitted') {
        row.result.failure = absent ? { code: 'BENCHMARK_REQUIRED_ARTIFACT_MISSING', message: 'The submission lacks a required Benchmark artifact.' } :
          input.error ?? { code: 'BENCHMARK_EXECUTION_FAILED', message: 'Benchmark device execution failed.' };
        return receipt;
      }
      const evaluationId = 'be-' + randomUUID();
      row.result.execution.submissionSource = 'device';
      row.result.evaluation = { evaluationId, status: 'queued' };
      row.availableAt = Date.now();
      return { ...receipt, evaluationRunId: evaluationId };
    });
  }

  async function prepareUpload(context: BenchmarkCallbackContext, file: ArtifactUploadMetadata, kind?: string): Promise<ArtifactUploadTarget> {
    if (context.kind === 'execution' ? kind !== undefined || file.name.includes('/') : kind === undefined) throw invalidArtifact();
    const locator = await find(context);
    function existing(row: NativeBenchmarkCase) {
      const found = filesOf(row, context.kind).find(item => item.descriptor.name === file.name);
      if (found && (found.descriptor.sha256 !== file.sha256 || found.descriptor.mediaType !== file.mediaType ||
        found.descriptor.kind !== kind || found.descriptor.sizeBytes !== file.sizeBytes)) throw conflict();
      return found;
    }
    function checkCase(row: NativeBenchmarkCase) {
      if (context.kind === 'execution' && row.deviceDelivery && row.deviceDelivery.acknowledgedAt === undefined) throw staleBenchmarkAttempt();
      const saved = existing(row);
      if (!saved?.ref) openCase(row, context.kind);
      return saved;
    }
    const prior = checkCase(await records.getCase(locator));
    const receipt = (artifactId: string) => ({ artifactId, sha256: file.sha256, size: file.sizeBytes });
    return {
      context: locator.context,
      previous: prior?.ref ? receipt(prior.descriptor.artifactId) : undefined,
      async reserve() {
        const slot = await records.changeCase(locator, row => {
          const saved = checkCase(row);
          if (saved) return saved;
          const files = filesOf(row, context.kind);
          if (files.length >= 24 || files.reduce((total, item) => total + item.descriptor.sizeBytes, file.sizeBytes) > 64 * 1024 ** 2) {
            throw benchmarkError('BENCHMARK_ARTIFACT_QUOTA_EXCEEDED', 'payload-too-large', 'Benchmark artifact quota exceeded.');
          }
          const descriptor = { artifactId: 'ba-' + locator.id + '-' + randomUUID(), ...file, ...(kind && { kind }) };
          const reserved: SavedBenchmarkArtifact = { descriptor };
          files.push(reserved);
          return reserved;
        });
        return {
          async associate(ref) {
            return records.changeCase(locator, row => {
              const saved = checkCase(row);
              if (!saved || saved.descriptor.artifactId !== slot.descriptor.artifactId) throw conflict();
              saved.ref ??= ref;
              return receipt(saved.descriptor.artifactId);
            });
          },
        };
      },
    };
  }

  return {
    token,
    prepareUpload,
    async authenticate({ projectId, kind, credential, resourceId }) {
      const [id] = (credential ?? '').split('.');
      const validScope = identityPattern.test(id) && (kind === 'execution' ? id.startsWith('br-') : id.startsWith('be-'));
      const expected = validScope ? token(projectId, kind, id) : '';
      if (!expected || !credential || Buffer.byteLength(credential) !== expected.length ||
        !timingSafeEqual(Buffer.from(credential, 'utf8'), Buffer.from(expected, 'utf8'))) {
        throw benchmarkError('BENCHMARK_CALLBACK_UNAUTHENTICATED', 'unauthenticated', 'Provide a valid Benchmark callback credential.');
      }
      if (resourceId !== undefined && id !== resourceId) throw forbidden();
      return { projectId, kind, resourceId: id };
    },
    async progress(context, progress) {
      if (context.kind !== progress.kind) throw forbidden();
      await recordProgress(await find(context), progress);
      return accepted;
    },
    async completeExecution(context, input) {
      if (context.kind !== 'execution') throw forbidden();
      return recordExecution(await find(context), input);
    },
    progressDevice(locator, attempt, progress) {
      if (progress.kind !== 'execution') throw forbidden();
      return recordProgress(locator, progress, attempt);
    },
    async completeDevice(locator, attempt, input) {
      if (input.kind !== 'execution') throw forbidden();
      return (await recordExecution(locator, input, attempt)).status === 'submitted' ? 'processed' : 'failed';
    },
    async completeEvaluation(context, input) {
      if (context.kind !== 'evaluation') throw forbidden();
      const locator = await find(context);
      const hash = benchmarkFingerprint(input);
      return records.changeCase(locator, row => {
        const response = (normalizedResult: BenchmarkNormalizedResult) => ({
          accepted: true as const, evaluationStatus: input.status, normalizationStatus: 'completed' as const, normalizedResult,
        });
        if (row.evaluationReceipt) {
          if (row.evaluationReceipt.hash !== hash) throw conflict();
          return response(row.evaluationReceipt.result);
        }
        openCase(row, 'evaluation');
        const evidenceArtifacts = references(input.evidenceArtifactIds, row.evaluationArtifacts);
        const raw = input.rawResult && typeof input.rawResult === 'object' && !Array.isArray(input.rawResult) ? input.rawResult : {};
        const scored = input.status === 'completed';
        const score = scored && typeof raw.score === 'number' && Number.isFinite(raw.score) && raw.score >= 0 && raw.score <= 100 ? raw.score : null;
        const verdict = raw.verdict;
        if (scored && (score === null || (verdict !== 'pass' && verdict !== 'warn' && verdict !== 'fail'))) throw invalidScore();
        const outcome = verdict === 'pass' || verdict === 'warn' || verdict === 'fail' ? verdict : 'fail';
        const summary = input.error?.message ?? (typeof raw.summary === 'string' ? raw.summary.slice(0, 4096) :
          scored ? 'Evaluator score recorded.' : 'Evaluator did not produce a score.');
        const result: BenchmarkNormalizedResult = { status: scored ? 'done' : 'failed', score, verdict: scored ? outcome : 'fail',
          summary, primaryMetric: { key: 'benchmark.score', value: score, aggregation: 'mean' }, points: [],
          evidence: { artifactIds: input.evidenceArtifactIds, cleanup: input.cleanup }, nativeMetrics: input.rawResult,
          ...(input.error && { errorMessage: input.error.message }) };
        row.evaluationReceipt = { hash, result };
        row.result.evaluation!.status = input.status;
        row.result.runStatus = scored ? 'evaluated' : input.status === 'submission_invalid' ? 'submission_invalid' : 'evaluation_failed';
        row.result.outcome = scored ? outcome : null;
        row.result.score = score;
        row.result.summary = summary;
        row.result.primaryMetric = scored ? { key: 'benchmark.score', value: score } : null;
        row.result.nativeMetrics = input.rawResult;
        row.result.failure = input.error ? { code: input.error.code, message: input.error.message } :
          scored ? null : { code: input.status === 'submission_invalid' ? 'BENCHMARK_SUBMISSION_INVALID' : 'BENCHMARK_EVALUATION_FAILED', message: summary };
        row.result.evidenceArtifacts = evidenceArtifacts;
        return response(result);
      });
    },
    async upload(context, file) {
      if (file.resourceId && file.resourceId !== context.resourceId) throw forbidden();
      const metadata = { name: file.name, mediaType: file.mediaType, sha256: file.sha256, sizeBytes: file.bytes.byteLength };
      const target = await prepareUpload(context, metadata, file.kind);
      async function* content() { yield file.bytes; }
      try {
        return await persistArtifactUpload(artifacts, target, metadata, content());
      } catch (error) {
        if (error instanceof ApplicationError && error.definition.code === 'ARTIFACT_CONTENT_MISMATCH') throw invalidArtifact();
        throw error;
      }
    },
    async download(context, artifactId) {
      if (context.kind !== 'evaluation') throw forbidden();
      const locator = await find(context);
      const row = await records.getCase(locator);
      if (!row.result.submissions.some(item => item.artifactId === artifactId)) throw notFound();
      const artifact = row.executionArtifacts.find(item => item.descriptor.artifactId === artifactId);
      if (!artifact) throw notFound();
      openCase(row, 'evaluation');
      return bytes(locator.context, artifact);
    },
    async userArtifact(context, artifactId, evaluationId) {
      const runId = artifactPattern.exec(artifactId)?.[1];
      if (!runId) throw notFound();
      const locator = await records.lookup(context.projectId, 'execution', runId, context.requestId);
      if (!locator || locator.context.workspaceId !== context.workspaceId || locator.context.principalId !== context.principalId) throw notFound();
      const row = await records.getCase(locator);
      if (evaluationId && row.result.evaluation?.evaluationId !== evaluationId) throw notFound();
      const files = evaluationId ? row.evaluationArtifacts : row.executionArtifacts;
      const visible = evaluationId ? row.result.evidenceArtifacts : row.result.submissions;
      const artifact = files.find(item => item.descriptor.artifactId === artifactId);
      if (!artifact || !visible.some(item => item.artifactId === artifactId)) throw notFound();
      return bytes(context, artifact);
    },
    async process(locator) {
      const record = await records.getExperiment(locator.context, locator.experimentId);
      const plan = record.experiment.plan;
      const dispatchTicket = randomUUID();
      const next = await records.changeCase(locator, (row): BenchmarkEvaluationDispatch | undefined => {
        const now = Date.now();
        if (record.cancelled || row.availableAt > now || settledBenchmarkCase(row.result)) return;
        if (row.result.runStatus !== 'submitted') {
          if (activeExecutionStates.includes(row.result.runStatus) && row.executionDeadline && row.executionDeadline <= now) {
            failBenchmarkExecutionTimeout(row);
          }
          return;
        }
        const evaluation = row.result.evaluation!;
        if ((row.evaluationDeadline && row.evaluationDeadline <= now) || !config.dispatchEvaluation) {
          row.result.runStatus = 'evaluation_failed';
          evaluation.status = 'failed';
          row.result.failure = { code: config.dispatchEvaluation ? 'BENCHMARK_EVALUATOR_TIMEOUT' : 'BENCHMARK_EVALUATOR_UNAVAILABLE',
            message: config.dispatchEvaluation ? 'The evaluator completion deadline expired.' : 'No Benchmark evaluator endpoint is configured.' };
          return;
        }
        row.evaluationDeadline ??= now + plan.timeoutSeconds * 1000 + 90_000;
        row.dispatchTicket = dispatchTicket;
        row.dispatchAttempts = (row.dispatchAttempts ?? 0) + 1;
        row.availableAt = now + 45_000;
        if (evaluation.status === 'queued') evaluation.status = 'dispatching';
        const source = record.manifest.cases.find(item => item.id === row.result.caseId)!;
        return { projectId: locator.context.projectId, evaluationId: evaluation.evaluationId, executionRunId: locator.id,
          experimentId: locator.experimentId, caseId: source.id, datasetContentHash: plan.dataset.digest, adapterKey: plan.adapterKey,
          evaluatorKey: plan.evaluatorKey, timeoutSeconds: plan.timeoutSeconds, artifacts: row.result.submissions,
          payload: source.evaluationPayload, agentModel: plan.model || plan.agent,
          callbackToken: token(locator.context.projectId, 'evaluation', evaluation.evaluationId) };
      });
      if (!next) return;
      let dispatched = false;
      try {
        await config.dispatchEvaluation!(next);
        dispatched = true;
      } catch (error) { config.reporter?.(error); }
      await records.changeCase(locator, row => {
        if (row.dispatchTicket !== dispatchTicket || row.result.runStatus !== 'submitted') return;
        if (dispatched) {
          row.dispatchAccepted = true;
          if (row.result.evaluation?.status === 'dispatching') row.result.evaluation.status = 'accepted';
        }
        const wait = row.dispatchAccepted ? 15_000 : Math.min(1_000 * 2 ** (row.dispatchAttempts ?? 0), 15_000);
        row.availableAt = Math.min(Date.now() + wait, row.evaluationDeadline!);
      });
    },
  };
}
