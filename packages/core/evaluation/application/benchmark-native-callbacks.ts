import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactUploadMetadata, ArtifactUploadTarget } from '../../foundation/storage/interfaces/artifacts/upload';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import { persistArtifactUpload } from '../../foundation/storage/runtime/artifact-upload';
import {
  benchmarkEvaluationStages, benchmarkExecutionStages,
  type BenchmarkArtifactContent, type BenchmarkCallbackContext, type BenchmarkCallbackKind, type BenchmarkCallbackService,
  type BenchmarkCallbackProgress, type BenchmarkCaseState, type BenchmarkEvaluationDispatch,
  type BenchmarkExecutionCompletion, type BenchmarkNormalizedResult,
} from '../interfaces/benchmark-service';
import type { DeviceSocketState } from '../../foundation/device-protocol/schemas/socket';
import { harborTraceFailure } from '../../foundation/device-protocol/benchmark-execution';
import type { DatasetValue } from '../interfaces/dataset-service';
import { benchmarkError } from '../validation/benchmark-input';
import { benchmarkFingerprint, benchmarkSkillEvidence, settledBenchmarkCase } from './benchmark';
import type { NativeBenchmarkConfig } from '../interfaces/internal/benchmark-native';
import { harborAdapterAgent, harborTaskSnapshot, harborTrialArtifactName, type ReliabilityEvidence } from '../interfaces/harbor-benchmark';
import { queueHarborAdditionalEvaluation, resumeHarborTraceEvaluation } from './harbor-additional-evaluation';
import { harborExecutionExpires, type BenchmarkCaseLocator, type NativeBenchmarkCase, type SavedBenchmarkArtifact } from '../interfaces/internal/benchmark-native-records';
import { runWithHarborLease } from './harbor-work-lease';

const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const notFound = () => benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');
const forbidden = () => benchmarkError('BENCHMARK_CALLBACK_FORBIDDEN', 'forbidden', 'The credential is scoped to another Benchmark resource.');
const staleHarborCase = () => benchmarkError('HARBOR_CASE_STALE', 'conflict', 'This Harbor Case can no longer accept a result.');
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

function openCase(row: NativeBenchmarkCase, kind: BenchmarkCallbackKind, at = Date.now()) {
  if (kind === 'execution') {
    if (row.harborAnchorId && harborExecutionExpires(row) <= at) throw staleBenchmarkAttempt();
    if (!activeExecutionStates.includes(row.result.runStatus) || !row.executionDeadline || row.executionDeadline <= at) throw conflict();
  } else if (row.result.runStatus !== 'submitted' || !row.evaluationDeadline || row.evaluationDeadline <= at) throw conflict();
}

function trace(row: NativeBenchmarkCase, value?: string) {
  if (!value) return;
  if (!/^[a-f0-9]{32}$/.test(value) || (row.result.execution.traceId && row.result.execution.traceId !== value)) throw conflict();
  row.result.execution.traceId = value;
}

export function recordHarborScoringStart(row: NativeBenchmarkCase, reported: unknown, receivedAt: number) {
  if (row.result.scoringStartedAt !== undefined || typeof reported !== 'number' ||
      !Number.isSafeInteger(reported) || reported <= 0) return;
  const timing = row.result.timing;
  const start = timing?.startedAt ?? row.deviceDelivery?.acknowledgedAt ?? receivedAt;
  row.result.scoringStartedAt = Math.min(receivedAt, timing?.finishedAt ?? receivedAt, Math.max(start, reported));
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

function callbackAttempt(row: NativeBenchmarkCase, attempt?: number, harborAnchorId?: string, replay = false) {
  if (row.harborAnchorId !== harborAnchorId) throw staleBenchmarkAttempt();
  if (row.harborAnchorId) {
    if (!replay && (row.superseded || row.result.runStatus === 'cancelled')) throw staleHarborCase();
    if (row.deviceDelivery?.acknowledgedAt === undefined) throw staleBenchmarkAttempt();
    return attempt ?? row.deviceDelivery.attempt;
  }
  return attempt;
}

export function createNativeBenchmarkCallbacks(config: NativeBenchmarkConfig): BenchmarkCallbackService & {
  token(projectId: string, kind: BenchmarkCallbackKind, id: string): string;
  harborToken(projectId: string, anchorId: string): string;
  prepareUpload(context: BenchmarkCallbackContext, file: ArtifactUploadMetadata, kind?: string): Promise<ArtifactUploadTarget>;
  userArtifact(context: WorkspaceContext, artifactId: string, evaluationId?: string): Promise<BenchmarkArtifactContent>;
  download(context: BenchmarkCallbackContext, artifactId: string): Promise<BenchmarkArtifactContent>;
  process(locator: BenchmarkCaseLocator, signal?: AbortSignal): Promise<void>;
  progressDevice(locator: BenchmarkCaseLocator, attempt: number, progress: BenchmarkCallbackProgress): Promise<DeviceSocketState>;
  completeDevice(locator: BenchmarkCaseLocator, attempt: number, input: BenchmarkExecutionCompletion): Promise<DeviceSocketState>;
  completeHarborCase(locator: BenchmarkCaseLocator, harborAnchorId: string, attempt: number, input: BenchmarkExecutionCompletion): Promise<void>;
  completeEvaluation(context: BenchmarkCallbackContext & {
    verifiedEvidence?: ArtifactRef;
    reliabilityEvidence?: ReliabilityEvidence;
    reliabilityEvidenceArchive?: ArtifactRef;
    agentEvidenceArchive?: ArtifactRef;
  }, input: Parameters<BenchmarkCallbackService['completeEvaluation']>[1]):
    ReturnType<BenchmarkCallbackService['completeEvaluation']>;
} {
  const { records, artifacts } = config;
  const leaseMs = config.harborWorkerLeaseMs ?? 45_000;
  function ownsVerification(row: NativeBenchmarkCase, ticket: string, at: number) {
    return row.result.runStatus === 'submitted' && !row.superseded && row.dispatchTicket === ticket &&
      (row.dispatchLeaseExpiresAt ?? 0) > at && (row.evaluationDeadline ?? 0) > at;
  }
  function token(projectId: string, kind: BenchmarkCallbackKind, resourceId: string) {
    return resourceId + '.' + createHmac('sha256', config.signingKey).update(JSON.stringify([projectId, kind, resourceId])).digest('base64url');
  }
  function harborToken(projectId: string, anchorId: string) {
    return 'harbor.' + anchorId + '.' + createHmac('sha256', config.signingKey)
      .update(JSON.stringify([projectId, 'harbor-job', anchorId])).digest('base64url');
  }

  function validCredential(credential: string | undefined, expected: string) {
    return !!expected && !!credential && Buffer.byteLength(credential) === expected.length &&
      timingSafeEqual(Buffer.from(credential, 'utf8'), Buffer.from(expected, 'utf8'));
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

  async function recordProgress(locator: BenchmarkCaseLocator, progress: BenchmarkCallbackProgress, attempt?: number, harborAnchorId?: string) {
    return records.changeCase(locator, (row, at) => {
      if (progress.kind === 'execution') executionFence(row, callbackAttempt(row, attempt, harborAnchorId));
      if (progress.kind === 'execution' && row.executionReceipt || progress.kind === 'evaluation' && row.evaluationReceipt) return benchmarkDeviceState(row);
      openCase(row, progress.kind, at);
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

  async function recordHarborTrace(locator: BenchmarkCaseLocator,
    progress: NonNullable<Extract<BenchmarkCallbackProgress, { kind: 'execution' }>['progress']>, anchorId: string) {
    const record = await records.getExperiment(locator.context, locator.experimentId);
    if (record.deletedAt) throw notFound();
    return records.changeCase(locator, (row, at) => {
      executionFence(row, callbackAttempt(row, undefined, anchorId));
      if (row.result.runStatus === 'cancelled' || !row.executionReceipt && settledBenchmarkCase(row.result)) throw staleBenchmarkAttempt();
      if (progress.harborTraceStatus === 'upload_failed') {
        if (!row.result.execution.traceId) row.result.traceStatus = 'upload_failed';
        return;
      }
      if (!progress.traceId) throw conflict();
      const linked = Boolean(row.result.execution.traceId);
      trace(row, progress.traceId);
      row.result.traceStatus = undefined;
      if (!linked && !record.cancelled && settledBenchmarkCase(row.result)) resumeHarborTraceEvaluation(row, at);
    });
  }

  async function recordExecution(locator: BenchmarkCaseLocator, input: BenchmarkExecutionCompletion, attempt?: number, harborAnchorId?: string) {
    const record = await records.getExperiment(locator.context, locator.experimentId);
    const { harborTraceStatus, harborTrialStartedAt, harborScoringStartedAt, ...runFacts } = input.runFacts;
    const hash = benchmarkFingerprint(harborAnchorId ? { ...input, runFacts } : input);
    return records.changeCase(locator, (row, at) => {
      executionFence(row, callbackAttempt(row, attempt, harborAnchorId, Boolean(row.executionReceipt)));
      if (row.executionReceipt) {
        if (row.executionReceipt.hash !== hash) throw conflict();
        if (harborAnchorId && !row.superseded && row.result.runStatus !== 'cancelled') {
          recordHarborScoringStart(row, harborScoringStartedAt, at);
        }
        const evaluationRunId = row.executionReceipt.evaluationRunId ?? row.result.evaluation?.evaluationId;
        return { accepted: true as const, status: row.executionReceipt.status,
          ...(evaluationRunId && { evaluationRunId }) };
      }
      openCase(row, 'execution', at);
      const uploads = references(input.artifacts.map(item => item.artifactId), row.executionArtifacts);
      if (uploads.some((item, index) => item.name !== input.artifacts[index].name || item.sha256 !== input.artifacts[index].sha256)) {
        throw invalidArtifact();
      }
      trace(row, typeof input.runFacts.traceId === 'string' ? input.runFacts.traceId : undefined);
      if (harborAnchorId && !row.result.execution.traceId && !row.result.traceStatus &&
          (harborTraceFailure(harborTraceStatus) || harborTraceStatus === 'queued')) {
        row.result.traceStatus = harborTraceStatus;
      }
      const { jiuwenSessionId, jiuwenRequestId } = input.runFacts;
      if (harborAnchorId && harborAdapterAgent(record.experiment.plan.platform, record.experiment.plan.agent) === 'jiuwenswarm-enterprise' &&
        typeof jiuwenSessionId === 'string' && /^web_[A-Za-z0-9_-]{1,124}$/.test(jiuwenSessionId) &&
        typeof jiuwenRequestId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(jiuwenRequestId)) {
        row.enterpriseTrace = { sessionId: jiuwenSessionId, requestId: jiuwenRequestId };
      }
      const absent = input.status === 'succeeded' && record.manifest.requiredArtifacts.some(name => !uploads.some(item => item.name === name));
      const status = input.status === 'failed' ? 'execution_failed' : absent ? 'submission_invalid' : 'submitted';
      const receipt = { accepted: true as const, status };
      row.executionReceipt = { hash, status };
      row.result.runStatus = status;
      if (harborAnchorId) {
        const timing = row.result.timing ??= { startedAt: row.deviceDelivery?.acknowledgedAt ?? at, stageStartedAt: at };
        if (!row.result.trialStarted && typeof harborTrialStartedAt === 'number' &&
            Number.isSafeInteger(harborTrialStartedAt) && harborTrialStartedAt > 0) {
          timing.startedAt = Math.min(at, row.result.scoringStartedAt ?? at,
            Math.max(row.deviceDelivery?.acknowledgedAt ?? 0, harborTrialStartedAt));
          row.result.trialStarted = true;
        }
        recordHarborScoringStart(row, harborScoringStartedAt, at);
        timing.stageStartedAt = at;
        if (status !== 'submitted') timing.finishedAt = at;
      }
      row.result.submissions = uploads;
      if (status !== 'submitted') {
        row.result.failure = absent ? { code: 'BENCHMARK_REQUIRED_ARTIFACT_MISSING', message: 'The submission lacks a required Benchmark artifact.' } :
          input.error ?? { code: 'BENCHMARK_EXECUTION_FAILED', message: 'Benchmark device execution failed.' };
        if (row.enterpriseTrace) queueHarborAdditionalEvaluation(row, { ...record.experiment.plan, additionalEvaluators: [] }, at);
        return receipt;
      }
      const evaluationId = 'be-' + randomUUID();
      row.executionReceipt.evaluationRunId = evaluationId;
      row.result.execution.submissionSource = 'device';
      row.result.evaluation = { evaluationId, status: 'queued' };
      row.availableAt = at;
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
    function checkCase(row: NativeBenchmarkCase, at?: number) {
      if (row.harborAnchorId && context.kind === 'execution') callbackAttempt(row, undefined, context.harborAnchorId);
      if (context.kind === 'execution' && row.deviceDelivery && row.deviceDelivery.acknowledgedAt === undefined) throw staleBenchmarkAttempt();
      const saved = existing(row);
      if (!saved?.ref || row.harborAnchorId && context.kind === 'execution' && !row.executionReceipt) openCase(row, context.kind, at);
      return saved;
    }
    const prior = await records.changeCase(locator, checkCase);
    const receipt = (artifactId: string) => ({ artifactId, sha256: file.sha256, size: file.sizeBytes });
    return {
      context: locator.context,
      previous: prior?.ref ? receipt(prior.descriptor.artifactId) : undefined,
      async reserve() {
        const slot = await records.changeCase(locator, (row, at) => {
          const saved = checkCase(row, at);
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
            return records.changeCase(locator, (row, at) => {
              const saved = checkCase(row, at);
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
    harborToken,
    prepareUpload,
    async authenticate({ projectId, kind, credential, resourceId }) {
      if (kind === 'execution' && credential?.startsWith('harbor.')) {
        const [, anchor] = credential.split('.');
        if (!resourceId || !identityPattern.test(anchor) || !validCredential(credential, harborToken(projectId, anchor))) throw forbidden();
        const locator = await records.lookup(projectId, kind, resourceId);
        const row = locator && await records.getCase(locator);
        if (row?.harborAnchorId !== anchor || row.deviceDelivery?.acknowledgedAt === undefined) throw forbidden();
        if (row.superseded || row.result.runStatus === 'cancelled') throw staleHarborCase();
        return { projectId, kind, resourceId, harborAnchorId: anchor };
      }
      const [id] = (credential ?? '').split('.');
      const validScope = identityPattern.test(id) && (kind === 'execution' ? id.startsWith('br-') : id.startsWith('be-'));
      const expected = validScope ? token(projectId, kind, id) : '';
      if (!validCredential(credential, expected)) {
        throw benchmarkError('BENCHMARK_CALLBACK_UNAUTHENTICATED', 'unauthenticated', 'Provide a valid Benchmark callback credential.');
      }
      if (resourceId !== undefined && id !== resourceId) throw forbidden();
      return { projectId, kind, resourceId: id };
    },
    async progress(context, progress) {
      if (context.kind !== progress.kind) throw forbidden();
      const locator = await find(context);
      if (progress.kind === 'execution' && progress.progress?.harborTraceStatus) {
        if (!context.harborAnchorId) throw forbidden();
        await recordHarborTrace(locator, progress.progress, context.harborAnchorId);
      } else await recordProgress(locator, progress, undefined, context.harborAnchorId);
      return accepted;
    },
    async completeExecution(context, input) {
      if (context.kind !== 'execution') throw forbidden();
      return recordExecution(await find(context), input, undefined, context.harborAnchorId);
    },
    progressDevice(locator, attempt, progress) {
      if (progress.kind !== 'execution' || progress.progress?.harborTraceStatus) throw forbidden();
      return recordProgress(locator, progress, attempt);
    },
    async completeDevice(locator, attempt, input) {
      if (input.kind !== 'execution') throw forbidden();
      return (await recordExecution(locator, input, attempt)).status === 'submitted' ? 'processed' : 'failed';
    },
    async completeHarborCase(locator, harborAnchorId, attempt, input) {
      await recordExecution(locator, input, attempt, harborAnchorId);
    },
    async completeEvaluation(context, input) {
      if (context.kind !== 'evaluation') throw forbidden();
      const locator = await find(context);
      const { experiment: { plan } } = await records.getExperiment(locator.context, locator.experimentId);
      const hash = benchmarkFingerprint(input);
      return records.changeCase(locator, (row, at) => {
        if (row.result.evaluation?.evaluationId !== context.resourceId) throw conflict();
        const response = (normalizedResult: BenchmarkNormalizedResult) => ({
          accepted: true as const, evaluationStatus: input.status, normalizationStatus: 'completed' as const, normalizedResult,
        });
        if (row.evaluationReceipt) {
          if (row.evaluationReceipt.hash !== hash) throw conflict();
          return response(row.evaluationReceipt.result);
        }
        if (row.harborAnchorId && (!context.dispatchTicket || !ownsVerification(row, context.dispatchTicket, at))) throw conflict();
        if (context.dispatchTicket && row.dispatchTicket !== context.dispatchTicket) throw conflict();
        openCase(row, 'evaluation', at);
        const evidenceArtifacts = references(input.evidenceArtifactIds, row.evaluationArtifacts);
        const attachVerifiedArchive = (ref: ArtifactRef | undefined, name: string, kind: string) => {
          if (!ref) return;
          const descriptor = {
            artifactId: 'ba-' + locator.id + '-' + randomUUID(),
            name,
            mediaType: 'application/zip',
            sha256: ref.digest,
            sizeBytes: ref.sizeBytes,
            kind,
          };
          row.evaluationArtifacts.push({ descriptor, ref });
          evidenceArtifacts.push(descriptor);
        };
        if ('verifiedEvidence' in context) attachVerifiedArchive(context.verifiedEvidence, 'verifier.zip', 'verifier');
        if ('reliabilityEvidenceArchive' in context) attachVerifiedArchive(context.reliabilityEvidenceArchive, 'reliability.zip', 'reliability');
        if ('agentEvidenceArchive' in context) attachVerifiedArchive(context.agentEvidenceArchive, 'agent.zip', 'agent');
        if ('reliabilityEvidence' in context && context.reliabilityEvidence) {
          row.reliabilityEvidence = context.reliabilityEvidence;
        }
        const raw = input.rawResult && typeof input.rawResult === 'object' && !Array.isArray(input.rawResult) ? input.rawResult : {};
        const completed = input.status === 'completed';
        const score = completed && typeof raw.score === 'number' && Number.isFinite(raw.score) && raw.score >= 0 && raw.score <= 100 ? raw.score : null;
        const verdict = raw.verdict;
        const harborMetrics = row.harborAnchorId && raw.rewards && typeof raw.rewards === 'object' && !Array.isArray(raw.rewards)
          ? raw.rewards : undefined;
        const validVerdict = verdict === 'pass' || verdict === 'warn' || verdict === 'fail';
        const numericMetrics = harborMetrics && Object.keys(harborMetrics).length > 0 &&
          Object.values(harborMetrics).every(value => typeof value === 'number' && Number.isFinite(value));
        const optionalVerdict = numericMetrics && (score === null || verdict === undefined &&
          typeof harborMetrics.reward === 'number' && score === harborMetrics.reward * 100);
        if (completed && (!validVerdict || score === null) && !optionalVerdict) throw invalidScore();
        const outcome = validVerdict ? verdict : 'unknown';
        const summary = input.error?.message ?? (typeof raw.summary === 'string' ? raw.summary.slice(0, 4096) :
          completed ? 'Evaluator score recorded.' : 'Evaluator did not produce a score.');
        const reward = harborMetrics && typeof harborMetrics.reward === 'number' ? harborMetrics.reward : null;
        const primary = { key: row.harborAnchorId ? 'reward' : 'benchmark.score', value: row.harborAnchorId ? reward : score };
        const result: BenchmarkNormalizedResult = { status: completed ? 'done' : 'failed', score, verdict: completed ? outcome : 'fail',
          summary, primaryMetric: { ...primary, aggregation: 'mean' }, points: [],
          evidence: { artifactIds: evidenceArtifacts.map(item => item.artifactId), cleanup: input.cleanup }, nativeMetrics: harborMetrics ?? input.rawResult,
          ...(input.error && { errorMessage: input.error.message }) };
        row.evaluationReceipt = { hash, result };
        row.result.evaluation!.status = input.status;
        row.result.runStatus = completed ? 'evaluated' : input.status === 'submission_invalid' ? 'submission_invalid' : 'evaluation_failed';
        if (row.result.timing) row.result.timing.finishedAt = at;
        row.result.outcome = completed ? outcome : null;
        if (row.harborAnchorId && (raw.agentIssue === 'tool_timeout' || raw.agentIssue === 'interrupted')) {
          row.result.agentIssue = raw.agentIssue;
        }
        row.result.score = score;
        row.result.summary = summary;
        row.result.primaryMetric = completed && primary.value !== null ? primary : null;
        row.result.nativeMetrics = harborMetrics ?? input.rawResult;
        row.result.failure = input.error ? { code: input.error.code, message: input.error.message } :
          completed ? null : { code: input.status === 'submission_invalid' ? 'BENCHMARK_SUBMISSION_INVALID' : 'BENCHMARK_EVALUATION_FAILED', message: summary };
        row.result.evidenceArtifacts = evidenceArtifacts;
        if (row.result.execution.traceId) resumeHarborTraceEvaluation(row, at);
        queueHarborAdditionalEvaluation(row, plan, at);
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
    async process(locator, signal) {
      const record = await records.getExperiment(locator.context, locator.experimentId);
      const plan = record.experiment.plan;
      const dispatchTicket = randomUUID();
      const next = await records.changeCase(locator, (row, now): BenchmarkEvaluationDispatch | undefined => {
        if (record.cancelled || row.superseded || row.availableAt > now || settledBenchmarkCase(row.result)) return;
        if (row.result.runStatus !== 'submitted') {
          if (activeExecutionStates.includes(row.result.runStatus) && row.executionDeadline && row.executionDeadline <= now) {
            failBenchmarkExecutionTimeout(row);
          }
          return;
        }
        const evaluation = row.result.evaluation!;
        const evaluatorAvailable = row.harborAnchorId ? config.harbor : config.dispatchEvaluation;
        if ((row.evaluationDeadline && row.evaluationDeadline <= now) || !evaluatorAvailable) {
          row.result.runStatus = 'evaluation_failed';
          if (row.result.timing) row.result.timing.finishedAt = now;
          evaluation.status = 'failed';
          row.result.failure = { code: evaluatorAvailable ? 'BENCHMARK_EVALUATOR_TIMEOUT' : 'BENCHMARK_EVALUATOR_UNAVAILABLE',
            message: evaluatorAvailable ? 'The evaluator completion deadline expired.' : 'No Benchmark evaluator is configured.' };
          queueHarborAdditionalEvaluation(row, plan, now);
          return;
        }
        // Post-run artifact verification has its own deadline when the task controls agent execution.
        const timeoutSeconds = plan.timeoutSeconds ?? 600;
        row.evaluationDeadline ??= now + timeoutSeconds * 1000 + 90_000;
        row.dispatchTicket = dispatchTicket;
        row.dispatchAttempts = (row.dispatchAttempts ?? 0) + 1;
        row.dispatchLeaseExpiresAt = row.harborAnchorId ? Math.min(now + leaseMs, row.evaluationDeadline) : undefined;
        row.availableAt = row.dispatchLeaseExpiresAt ?? now + 45_000;
        if (evaluation.status === 'queued') evaluation.status = 'dispatching';
        const source = record.manifest.cases.find(item => item.id === (row.datasetCaseId ?? row.result.caseId))!;
        return { projectId: locator.context.projectId, evaluationId: evaluation.evaluationId, executionRunId: locator.id,
          experimentId: locator.experimentId, caseId: source.id, datasetContentHash: plan.dataset.digest, adapterKey: plan.adapterKey,
          evaluatorKey: plan.evaluatorKey, timeoutSeconds, artifacts: row.result.submissions,
          payload: source.evaluationPayload, agentModel: plan.model || plan.agent,
          callbackToken: token(locator.context.projectId, 'evaluation', evaluation.evaluationId) };
      });
      if (!next) return;
      const harbor = config.harbor;
      if (plan.adapterKey === 'harbor' && harbor) {
        const row = await records.getCase(locator);
        if (row.harborAnchorId) {
          if (row.dispatchTicket !== dispatchTicket || row.result.runStatus !== 'submitted') return;
          const snapshot = harborTaskSnapshot(next.payload);
          const artifact = row.executionArtifacts.find(file => file.descriptor.name === harborTrialArtifactName)?.ref;
          const agent = harborAdapterAgent(plan.platform, plan.agent);
          try {
            await runWithHarborLease(leaseMs, signal, () => records.changeCase(locator, (current, at) => {
              if (!ownsVerification(current, dispatchTicket, at)) return false;
              current.availableAt = current.dispatchLeaseExpiresAt = Math.min(at + leaseMs, current.evaluationDeadline!);
              return true;
            }), async ownershipSignal => {
              const result = snapshot && artifact
                ? await harbor.verify({ ...locator.context, signal: ownershipSignal }, {
                  ...snapshot, runId: locator.id, agent, model: plan.model,
                  ...(plan.agentSkill && { skillGroup: row.result.skillGroup,
                    expectedSkill: benchmarkSkillEvidence(record.pinnedAgentSkill!, row.result.skillGroup!) }),
                  ...(plan.platform === 'opencode' && plan.agent !== 'opencode' && { opencodeAgent: plan.agent.replace(/^opencode-host\./, '') }),
                  ...(row.reliability && { reliability: row.reliability }),
                }, artifact)
                : { failure: { code: 'HARBOR_RESULT_INVALID', message: 'The Harbor Trial or frozen Task is missing.' } };
              if (ownershipSignal.aborted) return;
              const reward = 'rewards' in result ? result.rewards.reward : undefined;
              const error = 'failure' in result ? result.failure : undefined;
              const normalized: Record<string, DatasetValue> = {};
              if ('rewards' in result) {
                normalized.rewards = result.rewards;
                if (result.agentIssue) normalized.agentIssue = result.agentIssue;
                if (typeof reward === 'number' && Number.isFinite(reward) && reward >= 0 && reward <= 1) {
                  normalized.score = reward * 100;
                  if (reward === 0 || reward === 1) normalized.verdict = reward === 1 ? 'pass' : 'fail';
                }
              }
              await this.completeEvaluation({
                projectId: locator.context.projectId, kind: 'evaluation', resourceId: next.evaluationId, dispatchTicket,
                verifiedEvidence: 'evidence' in result ? result.evidence : undefined,
                reliabilityEvidence: 'reliabilityEvidence' in result ? result.reliabilityEvidence : undefined,
                reliabilityEvidenceArchive: 'reliabilityEvidenceArchive' in result ? result.reliabilityEvidenceArchive : undefined,
                agentEvidenceArchive: 'agentEvidenceArchive' in result ? result.agentEvidenceArchive : undefined,
              },
                { status: error ? 'failed' : 'completed', rawResult: error ? null : normalized,
                  evidenceArtifactIds: [], runtimeFacts: {}, cleanup: {}, ...(error && { error: { ...error, retryable: false } }) });
            });
          } catch (error) { if (!signal?.aborted) config.reporter?.(error); }
          return;
        }
      }
      let dispatched = false;
      try {
        await config.dispatchEvaluation!(next, signal);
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
