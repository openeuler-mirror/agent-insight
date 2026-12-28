import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import type { ExperimentFeedbackService } from '../interfaces/experiment-feedback-service';
import { benchmarkAdapterKeyPattern, deviceBenchmarkKind, isBenchmarkArtifactName, type HarborCaseResult, type HarborJobProgress,
  harborReliabilityProtocol, type HarborJobResult, type HarborPreparationResult } from '../../foundation/device-protocol/benchmark-execution';
import { isDeviceSkillExecution, isOpenCodeAgentId } from '../../foundation/device-protocol/evaluation-execution';
import { prepareGrading } from './sandbox-scoring';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type {
  BenchmarkArtifactAdmission, BenchmarkCaseResult, BenchmarkDataset, BenchmarkDeviceJob, BenchmarkDeviceSocket,
  BenchmarkDraft, BenchmarkEnvironment, BenchmarkExecutionCompletion,
  BenchmarkExperimentOverview, BenchmarkManifest, BenchmarkPlan, BenchmarkReport, BenchmarkSelection, BenchmarkService, BenchmarkVerdict,
} from '../interfaces/benchmark-service';
import { benchmarkError, benchmarkInteger } from '../validation/benchmark-input';
import { benchmarkFingerprint, benchmarkSkillEvidence, settledBenchmarkCase, stableBenchmarkJson } from './benchmark';
import { summarizeExperimentList } from './experiment-list';
import { benchmarkDeviceState, createNativeBenchmarkCallbacks, failBenchmarkExecutionTimeout, staleBenchmarkAttempt } from './benchmark-native-callbacks';
import type { BenchmarkCaseLocator, NativeBenchmarkCase, NativeBenchmarkExperiment } from '../interfaces/internal/benchmark-native-records';
import type { NativeBenchmarkConfig } from '../interfaces/internal/benchmark-native';
import { createHarborJobs } from './harbor-native-jobs';
import { createHarborFeedback, harborAdditionalResultId } from './harbor-feedback';
import {
  harborTaskSnapshot, harborTrialArtifactName, isMountedHarborAgent,
  type FrozenReliabilityConfig, type ReliabilitySelection, type ReliabilitySlot,
} from '../interfaces/harbor-benchmark';
import { createHarborAdditionalWorker, restartHarborAdditionalEvaluation, unavailableHarborResult, unsupportedHarborEvaluator } from './harbor-additional-evaluation';
import { freezeReliabilityConfig, supportsHarborReliability } from './harbor-reliability-catalog';
import { validateReliabilityCatalog } from '../validation/harbor-reliability-catalog';
import { reliabilitySummary, type SlotRecord } from './harbor-reliability-metrics';
import { reliabilitySlots, slotCaseId } from './harbor-reliability-slots';

const experimentPrefix = 'benchmark-native-';
function requireLegacyEvaluatorSnapshots(record: NativeBenchmarkExperiment, refs = record.experiment.plan.additionalEvaluators) {
  if (!/^bexp_[a-f0-9]{32}$/.test(record.experiment.id)) return;
  const missing = refs?.filter(ref => ref.key.startsWith('custom-') &&
    !record.pinnedAdditionalEvaluators?.some(definition => definition.id === ref.key && definition.version === ref.version));
  if (missing?.length) {
    throw benchmarkError('HARBOR_LEGACY_EVALUATOR_SNAPSHOT_MISSING', 'conflict',
      'Custom evaluator definitions are missing from the historical experiment. Check the history migration preview before re-running.');
  }
}
const unavailable = () => benchmarkError('BENCHMARK_ENVIRONMENT_NOT_READY', 'conflict', 'A registered Benchmark worker and evaluator are required.', true);
const changed = () => benchmarkError('BENCHMARK_SELECTION_CHANGED', 'conflict', 'The Benchmark dataset or execution selection has changed.');
const missing = () => benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');

export function parseBenchmarkManifest(input: unknown): BenchmarkManifest {
  const invalid = () => benchmarkError('BENCHMARK_MANIFEST_INVALID', 'invalid-input', 'Invalid Benchmark manifest.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const manifest = input as BenchmarkManifest;
  const id = (value: unknown): value is string => typeof value === 'string' && benchmarkAdapterKeyPattern.test(value);
  const descriptor = (value: unknown, limit: number) => typeof value === 'string' && !!value.trim() &&
    Buffer.byteLength(value) <= limit && !value.includes('\0');
  if (!id(manifest.id) || !/^[A-Za-z0-9_-]+$/.test(manifest.id) ||
    !descriptor(manifest.name, 200) || !id(manifest.adapterKey) || manifest.adapterKey.length > 128 || !id(manifest.evaluatorKey) ||
    typeof manifest.revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(manifest.revision) ||
    typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.requiredArtifacts) || manifest.requiredArtifacts.length < 1 || manifest.requiredArtifacts.length > 24 ||
    !manifest.requiredArtifacts.every(isBenchmarkArtifactName) ||
    new Set(manifest.requiredArtifacts).size !== manifest.requiredArtifacts.length ||
    !Array.isArray(manifest.cases) || manifest.cases.length < 1 || manifest.cases.length > 2000 ||
    !manifest.cases.every(row => row && id(row.id) && /^[A-Za-z0-9_-]+$/.test(row.id) &&
      descriptor(row.externalCaseId, 160) && descriptor(row.input, 24 * 1024) &&
      Object.hasOwn(row, 'executionPayload') && row.executionPayload !== undefined &&
      Buffer.byteLength(stableBenchmarkJson(row.executionPayload)) <= 48 * 1024 &&
      Object.hasOwn(row, 'evaluationPayload') && row.evaluationPayload !== undefined &&
      Buffer.byteLength(stableBenchmarkJson(row.evaluationPayload)) <= 48 * 1024) ||
    new Set(manifest.cases.map(row => row.id)).size !== manifest.cases.length ||
    new Set(manifest.cases.map(row => row.externalCaseId)).size !== manifest.cases.length ||
    Buffer.byteLength(stableBenchmarkJson(manifest)) > 8 * 1024 ** 2) throw invalid();
  const uniform = manifest.uniformAgentTimeoutSeconds;
  if (uniform != null && (manifest.adapterKey !== 'harbor' || !Number.isFinite(uniform) || uniform <= 0)) throw invalid();
  return structuredClone(manifest);
}

function keyValue(key: string) {
  if (!/^[!-~]{1,256}$/.test(key) || key.includes(',')) {
    throw benchmarkError('BENCHMARK_INVALID_OPERATION_KEY', 'invalid-input', 'Provide a valid Idempotency-Key.');
  }
  return key;
}

function publicDataset(manifest: BenchmarkManifest, description = ''): BenchmarkDataset {
  const uniform = manifest.uniformAgentTimeoutSeconds;
  return {
    id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest), datasetKind: 'benchmark',
    name: manifest.name, readOnly: true, description, targetAgent: '', targetSkill: '', tags: [], fields: [],
    caseCount: manifest.cases.length, createdAt: manifest.createdAt, updatedAt: manifest.createdAt,
    benchmark: { adapterKey: manifest.adapterKey, evaluatorKey: manifest.evaluatorKey, displayName: manifest.name, status: 'ready',
      ...(manifest.adapterKey === 'harbor' && uniform && { uniformAgentTimeoutSeconds: uniform }),
      ...(manifest.adapterKey === 'harbor' && manifest.mixedAgentTimeouts && { mixedAgentTimeouts: true }) },
    cases: manifest.cases.map(({ id, externalCaseId, input, evaluationPayload }) => {
      const timeouts = manifest.adapterKey === 'harbor' && evaluationPayload && typeof evaluationPayload === 'object' &&
        !Array.isArray(evaluationPayload) && evaluationPayload.harborAgentTimeouts;
      return { id, externalCaseId, input, expectedOutput: '', evaluationFocus: '', tags: [], trajectory: '',
        values: { ...(Array.isArray(timeouts) && { harborAgentTimeouts: timeouts }) } };
    }),
  };
}

function status(record: NativeBenchmarkExperiment, rows: readonly NativeBenchmarkCase[]) {
  if (record.cancelled) return 'cancelled' as const;
  if (!record.runId) return 'draft' as const;
  if (rows.every(fullySettled)) {
    const allFailed = record.experiment.plan.adapterKey === 'harbor' && rows.length > 0 && rows.every(row =>
      row.result.runStatus !== 'evaluated' && !row.additionalEvaluation?.results.some(result => result.status === 'scored'));
    return allFailed ? 'failed' as const : 'completed' as const;
  }
  return rows.some(row => row.result.runStatus !== 'pending') ? 'running' as const : 'queued' as const;
}

function fullySettled(row: NativeBenchmarkCase) {
  return settledBenchmarkCase(row.result) && (row.additionalEvaluation?.traceOnly || row.additionalEvaluation?.state !== 'pending');
}

// Keep the official timestamps intact for verification and retries.
function additionalProgress(row: NativeBenchmarkCase) {
  const work = row.additionalEvaluation;
  if (!work || work.traceOnly || !settledBenchmarkCase(row.result)) return {};
  const timing = row.result.timing;
  return {
    additionalEvaluation: { state: work.state, resultCount: work.results.length },
    ...(timing && { timing: {
      startedAt: timing.startedAt,
      stageStartedAt: work.startedAt ?? timing.finishedAt ?? timing.stageStartedAt,
      finishedAt: work.state === 'pending' ? undefined : work.finishedAt === undefined
        ? timing.finishedAt : Math.max(timing.finishedAt ?? 0, work.finishedAt),
    } }),
  };
}

function retryReady(row: NativeBenchmarkCase, rows: readonly NativeBenchmarkCase[]) {
  const job = rows.find(candidate => candidate.result.execution.runId === row.harborAnchorId)?.harborJob;
  return !row.superseded && fullySettled(row) && (!job || Boolean(job.finish && (job.finish !== 'cancelled' || job.stopConfirmed)));
}

function pendingHarborStop(rows: readonly NativeBenchmarkCase[]) {
  return rows.some(row => row.harborJob && row.deviceDelivery?.acknowledgedAt !== undefined &&
    (!row.harborJob.finish || row.harborJob.finish === 'cancelled') && !row.harborJob.stopConfirmed);
}

function awaitingHarborTrace(row: NativeBenchmarkCase) {
  return !row.result.execution.traceId && (row.result.traceStatus === 'queued' ||
    Boolean(row.enterpriseTrace && row.additionalEvaluation?.state === 'pending'));
}

function cancelExperiment(record: NativeBenchmarkExperiment, rows: readonly NativeBenchmarkCase[], at: number) {
  record.cancelled = true;
  for (const row of rows) {
    if (row.harborJob && !row.harborJob.finish) {
      row.harborJob.finish = 'cancelled';
      row.harborJob.recovery = undefined;
    }
    if (row.additionalEvaluation?.state === 'pending') {
      row.additionalEvaluation.state = 'cancelled';
      row.additionalEvaluation.finishedAt = at;
      row.additionalEvaluation.ticket = undefined;
    }
    if (!settledBenchmarkCase(row.result)) {
      row.result.cancelledFrom = row.result.runStatus;
      row.result.runStatus = 'cancelled';
      if (row.result.timing) row.result.timing.finishedAt = at;
      if (row.result.evaluation) row.result.evaluation.status = 'cancelled';
    }
  }
}

function isFrozenReliability(value: ReliabilitySelection | FrozenReliabilityConfig | undefined): value is FrozenReliabilityConfig {
  return Boolean(value && 'catalogVersion' in value && typeof value.catalogVersion === 'string');
}

function skillSummary(skill: NonNullable<NativeBenchmarkExperiment['pinnedAgentSkill']>, rows: NativeBenchmarkCase[], ref: NonNullable<BenchmarkPlan['agentSkill']>) {
  const scores = { control: new Map<string, number>(), skill: new Map<string, number>() };
  for (const { result } of rows) {
    if (result.skillGroup && result.runStatus === 'evaluated' && result.score !== null) {
      scores[result.skillGroup].set(result.datasetCaseId ?? result.caseId, result.score);
    }
  }
  const mean = (values: number[]) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
  const groups = (ref.compare ? ['control', 'skill'] as const : ['skill'] as const).map(group => {
    const evidence = benchmarkSkillEvidence(skill, group);
    return { group, scored: scores[group].size, mean: mean([...scores[group].values()]),
      ...('groups' in skill && { snapshot: evidence && { version: evidence.version, contentSha256: evidence.contentSha256 } }) };
  });
  const deltas = [...scores.skill].flatMap(([id, score]) => scores.control.has(id) ? [score - scores.control.get(id)!] : []);
  return { name: ref.name, version: ref.version,
    ...(!('groups' in skill) && { contentSha256: benchmarkSkillEvidence(skill, 'skill')!.contentSha256 }),
    groups, pairs: deltas.length, delta: mean(deltas) };
}

function expectedSlotCount(plan: BenchmarkPlan): number {
  if (isFrozenReliability(plan.reliability)) {
    return plan.caseIds.length * reliabilitySlots(plan.reliability, Object.keys(plan.reliability.conditions)).length;
  }
  return plan.caseIds.length * (plan.agentSkill?.compare ? 2 : 1);
}

function sortReliabilityRows(record: NativeBenchmarkExperiment, rows: NativeBenchmarkCase[]): NativeBenchmarkCase[] {
  const frozen = isFrozenReliability(record.experiment.plan.reliability) ? record.experiment.plan.reliability : undefined;
  if (!frozen) return rows;
  const caseOrder = new Map(record.manifest.cases.map((item, index) => [item.id, index]));
  const slots = reliabilitySlots(frozen, Object.keys(frozen.conditions));
  const slotOrder = new Map(slots.map((slot, index) => [`${slot.condition}:${slot.repeat}`, index]));
  return [...rows].sort((left, right) => {
    const caseDiff = (caseOrder.get(left.datasetCaseId ?? left.result.caseId) ?? Number.MAX_SAFE_INTEGER)
      - (caseOrder.get(right.datasetCaseId ?? right.result.caseId) ?? Number.MAX_SAFE_INTEGER);
    if (caseDiff !== 0) return caseDiff;
    const leftSlot = left.reliability ? slotOrder.get(`${left.reliability.condition}:${left.reliability.repeat}`) : undefined;
    const rightSlot = right.reliability ? slotOrder.get(`${right.reliability.condition}:${right.reliability.repeat}`) : undefined;
    return (leftSlot ?? Number.MAX_SAFE_INTEGER) - (rightSlot ?? Number.MAX_SAFE_INTEGER);
  });
}

function summarizeReliability(frozen: FrozenReliabilityConfig, rows: readonly NativeBenchmarkCase[]) {
  const slotRecords: SlotRecord[] = rows.flatMap(row => {
    if (!row.reliability) return [];
    const evaluated = row.result.runStatus === 'evaluated' && row.result.evaluation?.status === 'completed';
    const reward = row.result.primaryMetric?.key === 'reward' ? row.result.primaryMetric.value
      : (row.result.nativeMetrics && typeof row.result.nativeMetrics === 'object' && !Array.isArray(row.result.nativeMetrics)
        ? (row.result.nativeMetrics as Record<string, unknown>).reward : undefined);
    const { outcome } = row.result;
    const correct = !evaluated ? null
      : reward === 0 || reward === 1 ? reward === 1
      : outcome === 'pass' || outcome === 'fail' ? outcome === 'pass' : null;
    return [{
      datasetCaseId: row.datasetCaseId ?? row.result.caseId,
      condition: row.reliability.condition,
      repeat: row.reliability.repeat,
      accepted: correct !== null,
      finished: settledBenchmarkCase(row.result),
      correct,
      evidence: row.reliabilityEvidence ?? null,
    }];
  });
  return reliabilitySummary(frozen, slotRecords);
}

function runRows(record: NativeBenchmarkExperiment): NativeBenchmarkCase[] {
  const ids = new Set(record.experiment.plan.caseIds);
  const frozen = isFrozenReliability(record.experiment.plan.reliability) ? record.experiment.plan.reliability : undefined;
  const slots = frozen ? reliabilitySlots(frozen, Object.keys(frozen.conditions)) : undefined;
  return record.manifest.cases.filter(item => ids.has(item.id)).flatMap(item => {
    const build = (caseId: string, datasetCaseId?: string, slot?: ReliabilitySlot): NativeBenchmarkCase => ({
      result: {
        caseId,
        ...(datasetCaseId && { datasetCaseId }),
        externalCaseId: item.externalCaseId,
        runStatus: 'pending', outcome: null, score: null,
        summary: null, primaryMetric: null, nativeMetrics: null,
        execution: { runId: 'br-' + randomUUID(), submissionSource: null, traceId: null },
        submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
      },
      ...(datasetCaseId && { datasetCaseId }),
      ...(slot && frozen && {
        reliability: {
          condition: slot.condition,
          perturbTools: frozen.perturbTools,
          maxInjections: frozen.maxInjections,
          repeat: slot.repeat,
          catalogVersion: frozen.catalogVersion,
        },
      }),
      executionArtifacts: [], evaluationArtifacts: [], availableAt: Date.now(),
    });
    const skill = record.experiment.plan.agentSkill;
    if (skill) {
      const groups = skill.compare ? ['control', 'skill'] as const : ['skill'] as const;
      return groups.map(group => {
        const row = skill.compare ? build(slotCaseId(item.id, group, 1), item.id) : build(item.id);
        row.result.skillGroup = group;
        return row;
      });
    }
    if (!slots) return [build(item.id)];
    return slots.map(slot => build(slotCaseId(item.id, slot.condition, slot.repeat), item.id, slot));
  });
}


export function createNativeBenchmark(config: NativeBenchmarkConfig): BenchmarkService & {
  readonly feedback: ExperimentFeedbackService;
  readonly deviceSocket: BenchmarkDeviceSocket;
  readonly artifactUpload: BenchmarkArtifactAdmission;
  downloadHarborJob(projectId: string, id: string, credential?: string): Promise<{ sizeBytes: number; content: AsyncIterable<Uint8Array> }>;
  completeHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, result: HarborJobResult): Promise<'received' | 'processed' | 'failed'>;
  progressHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, progress: HarborJobProgress): Promise<'received'>;
  completeHarborCase(context: WorkspaceContext, clientId: string, id: string, attempt: number,
    result: HarborCaseResult<BenchmarkExecutionCompletion>): Promise<void>;
  renewHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number): Promise<void>;
  completeHarborPreparation(context: WorkspaceContext, clientId: string, id: string, attempt: number,
    result: HarborPreparationResult): Promise<'processed' | 'failed'>;
  stopHarborJob(context: WorkspaceContext, clientId: string, active: { messageId: string; attempt: number }): Promise<boolean>;
  retryHarborCase(context: WorkspaceContext, experimentId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
  retryHarborResult(context: WorkspaceContext, experimentId: string, resultId: string, key: string): Promise<{ id: string; state: 'queued' }>;
  work(projectId: string, signal?: AbortSignal): Promise<boolean>;
  workHarbor(context: WorkspaceContext): Promise<boolean>;
  workAdditional(context: WorkspaceContext): Promise<boolean>;
} {
  if (Buffer.byteLength(config.signingKey) < 32) throw new Error('Benchmark callback signing key must contain at least 32 bytes.');
  const { records, devices, now = Date.now, deviceLeaseMs = 30_000 } = config;
  if (config.manifest) validateHarborManifest(config.manifest);
  function validateHarborManifest(manifest: BenchmarkManifest) {
    if (manifest.adapterKey !== 'harbor' || (manifest.evaluatorKey === 'harbor' && manifest.requiredArtifacts.length === 1 &&
        manifest.requiredArtifacts[0] === harborTrialArtifactName && manifest.cases.every(row => harborTaskSnapshot(row.evaluationPayload)))) return;
    throw benchmarkError('HARBOR_MANIFEST_INVALID', 'invalid-input', 'Configure a Harbor manifest with frozen Tasks and the Trial artifact.');
  }

  async function manifests(context: WorkspaceContext, datasetId?: string) {
    const entries = new Map<string, BenchmarkManifest>();
    if (config.manifest) entries.set(config.manifest.id, config.manifest);
    for (const manifest of await config.importedManifests?.(context, datasetId) ?? []) {
      if (!entries.has(manifest.id)) entries.set(manifest.id, manifest);
    }
    return [...entries.values()];
  }

  async function resolveManifest(context: WorkspaceContext, id?: string, revision?: string) {
    if (config.manifest && (id === undefined || id === config.manifest.id) &&
      (revision === undefined || revision === config.manifest.revision)) return config.manifest;
    return (await manifests(context, id)).find(manifest => (id === undefined || id === manifest.id) &&
      (revision === undefined || revision === manifest.revision));
  }

  function configuredDataset(manifest: BenchmarkManifest) {
    validateHarborManifest(manifest);
    const description = manifest === config.manifest ? undefined : config.importedDatasetDescription?.(manifest.id);
    const dataset = publicDataset(manifest, description);
    if (!(manifest.adapterKey === 'harbor' ? config.harbor : config.dispatchEvaluation)) dataset.benchmark.status = 'evaluator_unavailable';
    const evaluation = config.additionalEvaluation;
    if (evaluation && (manifest.adapterKey === 'harbor' && evaluation.custom ||
        evaluation.evaluators.list().some(ref => !unsupportedHarborEvaluator(evaluation.evaluators, ref, manifest.evaluatorKey)))) {
      dataset.benchmark.supportsAdditionalEvaluators = true;
    }
    return dataset;
  }

  function assetFor(manifest: BenchmarkManifest): EvaluationAsset {
    return { id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest) };
  }
  const callbacks = createNativeBenchmarkCallbacks(config);
  const executionLeaseMs = config.harborExecutionLeaseMs ?? 90_000;
  const harborJobs = createHarborJobs(records, config.artifacts, config.harbor, callbacks.harborToken, now, deviceLeaseMs,
    executionLeaseMs, runRows);

  async function loadCatalog(signal?: AbortSignal) {
    if (!config.harbor?.reliabilityCatalog) {
      throw benchmarkError('RELIABILITY_CATALOG_UNAVAILABLE', 'unavailable', 'Harbor reliability catalog is unavailable.', true);
    }
    try {
      return validateReliabilityCatalog(await config.harbor.reliabilityCatalog(signal));
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw benchmarkError('RELIABILITY_CATALOG_UNAVAILABLE', 'unavailable', 'Unable to load the reliability perturbation catalog.', true);
    }
  }

  function executionJob(record: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator, row: NativeBenchmarkCase): BenchmarkDeviceJob {
    const { plan } = record.experiment;
    const source = record.manifest.cases.find(candidate => candidate.id === (row.datasetCaseId ?? row.result.caseId))!;
    return { runId: locator.id, caseId: source.id, externalCaseId: source.externalCaseId,
      adapterKey: plan.adapterKey, agent: plan.agent, model: plan.model, timeoutSeconds: benchmarkInteger(plan.timeoutSeconds, 'timeoutSeconds', 1, 3600), input: source.input,
      payload: source.executionPayload, callbackToken: callbacks.token(locator.context.projectId, 'execution', locator.id) };
  }

  async function locateDevice(context: WorkspaceContext, clientId: string, messageId: string) {
    const locator = await records.lookup(context.projectId, 'execution', messageId, context.requestId);
    if (!locator || locator.clientId !== clientId || locator.context.principalId !== context.principalId ||
        locator.context.workspaceId !== context.workspaceId) throw missing();
    return { ...locator, context };
  }

  const deviceSocket: BenchmarkDeviceSocket = {
    register: (context, clientId, harbor, preparation) => records.recordPoll(context, clientId, harbor, preparation),
    unregister: (context, clientId) => records.removeDevice(context, clientId),
    refresh: (context, clients) => records.refreshDevices(context, clients),
    readyClients: (context, clients, harbor, preparation, parallel) => preparation
      ? records.readyHarborPreparations?.(context, clients) ?? Promise.resolve([])
      : records.readySocketClients(context, clients, now(), harbor, parallel),
    async claim(context, clientId, supportsHarbor, supportsPreparation, lane) {
      if (supportsPreparation && config.harborPreflight && records.pendingHarborPreparation && records.changeHarborPreparation) {
        const id = await records.pendingHarborPreparation(context, clientId);
        const command = id && await records.changeHarborPreparation(context, id, ({ harbor, preparation }, current) => {
          if (!harbor || harbor.clientId !== clientId || preparation.state !== 'checking' ||
            current >= harbor.expiresAt || (harbor.offeredUntil ?? 0) > current) return;
          const bytes = Buffer.from(JSON.stringify(harbor.input));
          harbor.digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
          harbor.attempt = (harbor.attempt ?? 0) + 1;
          harbor.offeredUntil = current + deviceLeaseMs;
          harbor.acknowledged = false;
          return { bytes, input: harbor.input, attempt: harbor.attempt };
        });
        if (id && command) {
          const { bytes, input, attempt } = command;
          async function* content() { yield bytes; }
          return { messageId: id, correlationId: id, type: deviceBenchmarkKind, version: '1', attempt, input,
            payload: await config.artifacts.put(context, content()) };
        }
      }
      if (supportsHarbor) {
        const job = await harborJobs.claim(context, clientId, lane === 'harbor');
        if (job) return job;
      }
      if (lane === 'harbor') return null;
      const current = now();
      const sent = await records.claimExecution(context, clientId, 'socket', current, (row, record, locator) => {
        const { deviceDelivery: previous, result } = row;
        if (record.cancelled || !(result.runStatus === 'pending' || result.runStatus === 'dispatching' &&
          previous && previous.acknowledgedAt === undefined && row.availableAt <= current)) return;
        const input = executionJob(record, locator, row);
        const bytes = Buffer.from(JSON.stringify(input));
        const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
        if (previous && previous.digest !== digest) {
          result.runStatus = 'dispatch_failed';
          result.failure = { code: 'BENCHMARK_DEVICE_INPUT_CHANGED', message: 'The original Benchmark command could not be recovered.' };
          return;
        }
        const attempt = (previous?.attempt ?? 0) + 1;
        row.deviceDelivery = { attempt, digest };
        row.availableAt = current + deviceLeaseMs;
        result.runStatus = 'dispatching';
        return { attempt, bytes, input, correlationId: locator.experimentId };
      });
      if (!sent) return null;
      const { bytes, attempt, input, correlationId } = sent;
      async function* content() { yield bytes; }
      const payload = await config.artifacts.put(context, content());
      return { messageId: input.runId, correlationId, type: deviceBenchmarkKind,
        version: '1', attempt, input, payload };
    },
    async acknowledge(context, clientId, messageId, { attempt, receivedDigest }) {
      if (messageId.startsWith('bp-') && records.changeHarborPreparation) {
        return records.changeHarborPreparation(context, messageId, ({ preparation, harbor }, current) => {
          if (!harbor || harbor.clientId !== clientId || harbor.attempt !== attempt || harbor.digest !== receivedDigest) throw staleBenchmarkAttempt();
          if (preparation.state !== 'checking' || current >= harbor.expiresAt) return { state: 'failed' as const };
          if ((harbor.offeredUntil ?? 0) <= current) throw staleBenchmarkAttempt();
          harbor.acknowledged = true;
          harbor.offeredUntil = Math.min(current + executionLeaseMs, harbor.expiresAt);
          return { state: 'received' as const };
        });
      }
      const locator = await locateDevice(context, clientId, messageId);
      if ((await records.getCase(locator)).harborJob) return { state: await harborJobs.acknowledge(locator, attempt, receivedDigest) };
      const current = now();
      const record = await records.getExperiment(context, locator.experimentId);
      return records.changeCase(locator, row => {
        const sent = row.deviceDelivery;
        if (!sent || sent.attempt !== attempt || sent.digest !== receivedDigest) throw staleBenchmarkAttempt();
        const state = benchmarkDeviceState(row);
        if (state !== 'received') return { state };
        if (sent.acknowledgedAt === undefined) {
          if (row.availableAt <= current) throw staleBenchmarkAttempt();
          sent.acknowledgedAt = current;
          row.availableAt = row.executionDeadline = current + benchmarkInteger(record.experiment.plan.timeoutSeconds, 'timeoutSeconds', 1, 3600) * 1000 + 60_000;
        } else if ((row.executionDeadline ?? 0) <= current) {
          failBenchmarkExecutionTimeout(row);
          return { state: 'failed' };
        }
        return { state };
      });
    },
    async progress(context, clientId, id, { attempt, progress }) {
      return { state: await callbacks.progressDevice(await locateDevice(context, clientId, id), attempt, progress) };
    },
    async complete(context, clientId, id, { attempt, result }) {
      return { state: await callbacks.completeDevice(await locateDevice(context, clientId, id), attempt, result) };
    },
  };

  async function targets(context: WorkspaceContext, adapterKey: string) {
    const isHarbor = adapterKey === 'harbor';
    const availableEvaluator = isHarbor ? config.harbor : config.dispatchEvaluation;
    const [registered, workers] = await Promise.all([devices.listRegistered(context),
      records.activeDevices(context, isHarbor, isHarbor && config.harborPreflight === true)]);
    return registered.flatMap(device => device.platforms.map(platform => {
      const missingCapabilities = device.status !== 'online' || !workers.has(device.id) ? [isHarbor ? 'harbor-job' : 'benchmark-worker'] : [];
      const unavailableReasons = availableEvaluator ? [] : ['BENCHMARK_EVALUATOR_UNAVAILABLE'];
      const ready = missingCapabilities.length === 0 && unavailableReasons.length === 0;
      const openCode = isHarbor && platform.id === 'opencode';
      const platformModels = platform.models ?? [];
      const reportedAgents = openCode ? (platform.benchmarkAgents ??
        platform.evaluationAgents?.map(agent => ({ id: agent.id, models: platformModels })) ?? [])
        .filter(agent => isOpenCodeAgentId(agent.id)) : platform.benchmarkAgents;
      const agentModels = isHarbor && reportedAgents
        ? Object.fromEntries(reportedAgents.map(agent => [agent.id, agent.models])) : undefined;
      const agents = agentModels ? Object.keys(agentModels) : isHarbor && platform.id === 'openjiuwen' ? ['jiuwenswarm', 'jiuwenswarm-enterprise'] : [platform.id];
      const inventory = device.commands?.find(command => command.type === deviceBenchmarkKind && command.version === '1')?.inventory;
      const supportsSkill = isHarbor && config.readAgentSkill && !!inventory && typeof inventory === 'object' &&
        'harborAgentSkill' in inventory && inventory.harborAgentSkill === true;
      return { clientId: device.id, name: device.name, hostname: device.hostname, platform: platform.id,
        ...(supportsSkill && { supportsAgentSkill: true }),
        ...(supportsSkill && 'harborSkillGroups' in inventory && inventory.harborSkillGroups === true && { supportsSkillGroups: true }),
        agents, models: platformModels, ...(agentModels && { agentModels }), ready, canPrepare: ready,
        unavailableReasons, missingCapabilities, parameterDefinitions: [] };
    }));
  }

  /** Bind reliability preparations to the protocol that the execution device must attest. */
  function selectionDigest(targetAsset: EvaluationAsset, selection: Omit<BenchmarkSelection, 'reliability'> & { reliability?: ReliabilitySelection | FrozenReliabilityConfig }) {
    const { caseIds, clientId, platform, agent, model, timeoutSeconds, concurrency, agentOptions, reliability } = selection;
    return benchmarkFingerprint([targetAsset, { caseIds, clientId, platform, agent, model, timeoutSeconds, concurrency,
      ...(selection.agentSkill && { agentSkill: selection.agentSkill }),
      ...(agentOptions && Object.keys(agentOptions.values).length && { agentOptions }),
      ...(reliability && { reliability, harborReliabilityProtocol }) }]);
  }

  function validateCases(selected: BenchmarkSelection, source: BenchmarkManifest) {
    if (selected.agentSkill && (source.adapterKey !== 'harbor' || selected.reliability ||
        !isMountedHarborAgent(selected.platform, selected.agent))) throw changed();
    if (source.adapterKey !== 'harbor') benchmarkInteger(selected.timeoutSeconds, 'timeoutSeconds', 1, 3600);
    const cases = new Set(source.cases.map(row => row.id));
    if (selected.caseIds.some(caseId => !cases.has(caseId)) ||
      selected.agentOptions && Object.keys(selected.agentOptions.values).length) throw changed();
  }

  async function selectionReady(context: WorkspaceContext, selection: BenchmarkSelection, adapterKey: string) {
    const target = (await targets(context, adapterKey)).find(item =>
      item.clientId === selection.clientId && item.platform === selection.platform);
    if (adapterKey === 'harbor' && config.harborPreflight && !selection.model) return false;
    return !!target?.ready && (!selection.agentSkill || target.supportsAgentSkill === true) &&
      (!selection.agentSkill?.groups || target.supportsSkillGroups === true) && target.agents.some(agent => agent === selection.agent) &&
      (!selection.model || (target.agentModels?.[selection.agent] ?? target.models).includes(selection.model));
  }

  async function readySelection(context: WorkspaceContext, selection: BenchmarkPlan, adapterKey: string) {
    if (selection.additionalEvaluators?.length && config.additionalEvaluation) {
      await prepareGrading(config.additionalEvaluation.evaluators);
    }
    if (!await selectionReady(context, selection, adapterKey)) throw unavailable();
  }

  async function readExperiment(context: WorkspaceContext, id: string) {
    const record = await records.getExperiment(context, id);
    if (record.deletedAt) throw missing();
    return record;
  }

  async function recordView(context: WorkspaceContext, id: string) {
    const record = await readExperiment(context, id);
    const allRows = record.runId ? await records.listCases(context, id) : [];
    return { record, allRows, rows: sortReliabilityRows(record, allRows.filter(row => !row.superseded)) };
  }

  function overview(record: NativeBenchmarkExperiment, rows: NativeBenchmarkCase[], allRows = rows): BenchmarkExperimentOverview {
    const state = status(record, rows);
    const results: BenchmarkExperimentOverview['results'] = rows.flatMap(row => {
      const { result, additionalEvaluation } = row;
      const officialId = result.execution.submissionSource === 'legacy' ? result.evaluation?.evaluationId : undefined;
      const historical = officialId ? { id: officialId, ...record.feedback?.scores[officialId] } : {};
      const official: BenchmarkExperimentOverview['results'] = result.runStatus === 'evaluated' && result.score !== null
        ? [{ caseId: result.caseId, status: 'scored', score: result.score, minimum: 0, maximum: 100,
          evaluator: { key: record.manifest.evaluatorKey, version: '1' }, ...historical }]
        : (officialId || record.experiment.plan.adapterKey === 'harbor' && settledBenchmarkCase(result) &&
          result.runStatus !== 'evaluated' && result.runStatus !== 'cancelled')
          ? [{ caseId: result.caseId, status: 'unscored', reason: result.failure?.code ?? (result.runStatus === 'evaluated' ? 'HARBOR_NO_PERCENTAGE_SCORE' : 'HARBOR_CASE_FAILED'),
            evaluator: { key: record.manifest.evaluatorKey, version: '1' }, ...historical }] : [];
      const supplemental = (!additionalEvaluation?.traceOnly ? additionalEvaluation?.results.map(value => {
        const id = harborAdditionalResultId(result.execution.runId, value.evaluator);
        return { ...value, id, ...record.feedback?.scores[id] };
      }) : undefined) ?? (settledBenchmarkCase(result) &&
        result.runStatus !== 'cancelled' ? (record.experiment.plan.additionalEvaluators ?? []).map(ref =>
          unavailableHarborResult(result.caseId, ref, 'BENCHMARK_ADDITIONAL_CASE_FAILED', result.execution.traceId ?? undefined)) : []);
      return [...official, ...supplemental];
    });
    return { experiment: { ...record.experiment, state }, results,
      ...(record.cancelled && pendingHarborStop(allRows) && { cancellationPending: true }),
      ...(rows.some(awaitingHarborTrace) && { traceLinksPending: true }),
      ...(record.runId && state !== 'draft' && { job: { id: record.runId, state,
        completedCases: rows.filter(fullySettled).length, totalCases: rows.length } }) };
  }

  function draftRecord(draft: BenchmarkDraft, source: BenchmarkManifest): NativeBenchmarkExperiment {
    const { agentOptions, ...plan } = draft.plan;
    const selected = new Set(plan.caseIds);
    if (agentOptions && Object.keys(agentOptions.values).length) throw changed();
    return { manifest: { ...source, cases: source.cases.filter(item => selected.has(item.id)) }, experiment: { ...draft, plan, id: experimentPrefix + randomUUID(),
      createdAt: new Date().toISOString(), state: 'draft' } };
  }

  // Old publications predate the summary. Cache by frozen revision without changing its digest.
  const historicalTimeouts = new Map<string, Promise<{ uniformAgentTimeoutSeconds: number | null; mixedAgentTimeouts: boolean } | null>>();
  const service: BenchmarkService = {
    callbacks,
    async dataset(context, revision, id) {
      const manifest = await resolveManifest(context, id, revision);
      if (!manifest) throw missing();
      const dataset = configuredDataset(manifest);
      if (manifest.adapterKey === 'harbor' && manifest.uniformAgentTimeoutSeconds == null && config.harbor?.readDatasetAgentTimeout) {
        let pending = historicalTimeouts.get(dataset.digest);
        if (!pending) {
          const snapshots = manifest.cases.map(row => harborTaskSnapshot(row.evaluationPayload)!);
          pending = config.harbor.readDatasetAgentTimeout(snapshots).catch(error => {
            historicalTimeouts.delete(dataset.digest);
            config.reporter?.(error);
            return null;
          });
          historicalTimeouts.set(dataset.digest, pending);
        }
        const summary = await pending;
        if (summary?.mixedAgentTimeouts) dataset.benchmark.mixedAgentTimeouts = true;
        if (summary?.uniformAgentTimeoutSeconds) {
          delete dataset.benchmark.mixedAgentTimeouts;
          dataset.benchmark.uniformAgentTimeoutSeconds = summary.uniformAgentTimeoutSeconds;
        }
      }
      return dataset;
    },
    async listDatasets(context) {
      return (await manifests(context)).map(manifest => {
        const { cases: _cases, fields: _fields, ...dataset } = configuredDataset(manifest);
        return dataset;
      });
    },
    recognizesDataset: async (id, context) => Boolean(await resolveManifest(context, id)),
    recognizesExperiment: id => id.startsWith(experimentPrefix) || /^bexp_[a-f0-9]{32}$/.test(id),
    async targets(context, id, revision) {
      const manifest = await resolveManifest(context, id, revision);
      if (!manifest) throw missing();
      return { benchmarkKey: manifest.adapterKey, items: await targets(context, manifest.adapterKey) };
    },
    async prepare(context, input) {
      const source = 'sourceExperimentId' in input;
      if (source && !service.recognizesExperiment(input.sourceExperimentId)) return { state: 'skipped' };
      const prior = source ? await readExperiment(context, input.sourceExperimentId) : undefined;
      if (prior) requireLegacyEvaluatorSnapshots(prior);
      const manifest = source ? prior?.manifest : await resolveManifest(context, input.datasetId);
      if (!manifest) return { state: 'skipped' };
      const selection: BenchmarkPlan | BenchmarkSelection = prior?.experiment.plan ?? input as BenchmarkSelection;
      const targetAsset = prior?.experiment.plan.dataset ?? assetFor(manifest);
      if (!source && (input.datasetRevision && input.datasetRevision !== targetAsset.revision ||
        input.datasetDigest && input.datasetDigest !== targetAsset.digest)) throw changed();
      validateCases(selection, manifest);
      if (selection.reliability && manifest.adapterKey !== 'harbor') {
        throw benchmarkError('RELIABILITY_AGENT_UNSUPPORTED', 'invalid-input', 'Reliability evaluation only supports Harbor Benchmark datasets.');
      }
      const contextDigest = selectionDigest(targetAsset, selection);
      const taskId = 'bp-' + benchmarkFingerprint([context.projectId, context.workspaceId, context.principalId, input.requestId]).slice(7);
      let preparation: BenchmarkEnvironment = { taskId, contextDigest, state: 'ready',
        message: 'A registered Benchmark worker and an evaluator endpoint are configured.', issues: [] };
      if (manifest.adapterKey === 'harbor' && selection.platform === 'opencode' && selection.agent === 'opencode') {
        preparation = { taskId, contextDigest, state: 'needs_action', message: 'Select an OpenCode Agent on the device.',
          issues: [{ code: 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE', message: 'Select an OpenCode Agent on the device.' }] };
      } else if (!await selectionReady(context, selection, manifest.adapterKey)) {
        preparation = { taskId, contextDigest, state: 'needs_action', message: 'Benchmark worker or evaluator is unavailable.',
          issues: [{ code: 'BENCHMARK_ENVIRONMENT_NOT_READY', message: 'Start the registered Benchmark worker and configure its evaluator.' }] };
      }
      if (preparation.state === 'ready' && manifest.adapterKey === 'harbor' && config.harborPreflight && records.changeHarborPreparation) {
        const reliability = selection.reliability ? {
          catalogVersion: isFrozenReliability(selection.reliability)
            ? selection.reliability.catalogVersion
            : (await loadCatalog(context.signal)).version,
        } : undefined;
        return records.createPreparation(context, { ...preparation, state: 'checking', message: 'Checking the selected execution device.' },
          benchmarkFingerprint(input), { clientId: selection.clientId, expiresAt: now() + 12 * 60_000,
            input: { kind: 'harbor-prepare', platform: selection.platform, agent: selection.agent, model: selection.model,
              ...(reliability && { reliability }) } });
      }
      return records.createPreparation(context, preparation, benchmarkFingerprint(input));
    },
    preparation: records.getPreparation,
    async create(context, draft, key) {
      const operation = 'create:' + benchmarkFingerprint(keyValue(key));
      const digest = benchmarkFingerprint(draft);
      const prior = await records.created?.(context, operation, digest);
      if (prior) return prior.experiment;
      const { plan } = draft;
      const manifest = await resolveManifest(context, plan.dataset.id, plan.dataset.revision);
      if (!manifest) throw changed();
      const asset = assetFor(manifest);
      if (benchmarkFingerprint(plan.dataset) !== benchmarkFingerprint(asset) ||
        plan.adapterKey !== manifest.adapterKey || plan.evaluatorKey !== manifest.evaluatorKey ||
        plan.executionProfileDigest) throw changed();
      validateCases(plan, manifest);
      if (!plan.environment) throw unavailable();
      const preparation = await records.getPreparation(context, plan.environment.taskId);
      if (preparation.state !== 'ready' || preparation.contextDigest !== plan.environment.contextDigest ||
        preparation.contextDigest !== selectionDigest(asset, plan)) throw changed();
      const row = draftRecord(draft, manifest);
      if (plan.agentSkill) {
        const { name, version, groups } = plan.agentSkill;
        const freeze = async (selected: number) => {
          const files = await config.readAgentSkill?.(context, name, selected);
          if (!files || !isDeviceSkillExecution({ skill: { name, version: selected, files } })) {
            throw benchmarkError('BENCHMARK_AGENT_SKILL_INVALID', 'invalid-input', 'Select a valid Skill snapshot up to 64 KiB.');
          }
          return { name, version: selected, files };
        };
        row.pinnedAgentSkill = groups ? { groups: {
          control: groups.control === null ? null : await freeze(groups.control),
          skill: groups.skill === null ? null : await freeze(groups.skill),
        } } : await freeze(version);
      }
      if (manifest.adapterKey === 'harbor' && !plan.reliability && plan.timeoutSeconds === manifest.uniformAgentTimeoutSeconds) delete row.experiment.plan.timeoutSeconds;
      if (plan.reliability !== undefined) {
        if (manifest.adapterKey !== 'harbor' || !supportsHarborReliability(plan.platform, plan.agent)) {
          throw benchmarkError('RELIABILITY_AGENT_UNSUPPORTED', 'invalid-input',
            'Reliability evaluation supports mounted OpenCode, xiaoO, and JiuwenSwarm.');
        }
        const catalog = await loadCatalog(context.signal);
        const frozen = isFrozenReliability(plan.reliability)
          ? plan.reliability
          : freezeReliabilityConfig(catalog, plan.reliability.classes, plan.reliability.conditions);
        const slots = reliabilitySlots(frozen, Object.keys(frozen.conditions));
        const maxSlots = config.reliabilityMaxSlots ?? 2000;
        const totalSlots = plan.caseIds.length * slots.length;
        if (totalSlots > maxSlots) {
          throw benchmarkError('RELIABILITY_SLOTS_EXCEEDED', 'invalid-input',
            `Reliability evaluation would generate ${totalSlots} runs, exceeding the limit of ${maxSlots}.`);
        }
        if (config.harbor?.taskBudgets) {
          const selected = manifest.cases.filter(item => plan.caseIds.includes(item.id));
          const snapshots = selected.map(item => {
            const snapshot = harborTaskSnapshot(item.evaluationPayload);
            if (!snapshot) throw benchmarkError('HARBOR_SNAPSHOT_INVALID', 'invalid-content', 'The Harbor Task snapshot is invalid.');
            return snapshot;
          });
          const { requiredTimeoutSeconds } = await config.harbor.taskBudgets(context, snapshots);
          if (plan.timeoutSeconds !== undefined && plan.timeoutSeconds < requiredTimeoutSeconds) {
            throw benchmarkError('RELIABILITY_TIMEOUT_TOO_SHORT', 'invalid-input',
              `Reliability evaluation requires timeoutSeconds >= ${requiredTimeoutSeconds} for the selected tasks.`);
          }
        }
        row.experiment.plan.reliability = frozen;
      }
      if (manifest.adapterKey === 'harbor') {
        const device = (await devices.listRegistered(context)).find(device => device.id === plan.clientId);
        const platform = device?.platforms.find(platform => platform.id === plan.platform);
        const label = platform?.evaluationAgents?.find(agent => agent.id === plan.agent)?.label.trim();
        if (label && label !== plan.agent) row.experiment.plan.agentLabel = label;
      }
      if (plan.additionalEvaluators?.length) {
        const refs = plan.additionalEvaluators;
        const evaluation = config.additionalEvaluation;
        const invalid = () => benchmarkError('BENCHMARK_ADDITIONAL_EVALUATOR_INVALID', 'invalid-input',
          'Select published evaluator versions that can score the execution trace without a reference answer.');
        if (!evaluation ||
            new Set(refs.map(ref => JSON.stringify([ref.key, ref.version]))).size !== refs.length) throw invalid();
        const pinned: NonNullable<NativeBenchmarkExperiment['pinnedAdditionalEvaluators']>[number][] = [];
        for (const ref of refs) {
          if (!unsupportedHarborEvaluator(evaluation.evaluators, ref, manifest.evaluatorKey)) continue;
          if (plan.reliability || manifest.adapterKey !== 'harbor' || !evaluation.custom || evaluation.evaluators.get(ref) || ref.key === manifest.evaluatorKey || ref.key.startsWith('benchmark:')) throw invalid();
          const definition = await evaluation.custom.resolve(context, ref.key, ref.version).catch(error => {
            if (error instanceof ApplicationError && ['not-found', 'forbidden', 'unsupported-operation'].includes(error.definition.category)) {
              throw invalid();
            }
            throw error;
          });
          if (definition.id !== ref.key || definition.version !== ref.version ||
              /\{\{\s*reference_output\s*\}\}/u.test(definition.systemPrompt + '\n' + (definition.userPrompt ?? ''))) throw invalid();
          pinned.push(definition);
        }
        if (Buffer.byteLength(JSON.stringify(pinned)) > 1024 * 1024) throw invalid();
        if (pinned.length) row.pinnedAdditionalEvaluators = pinned;
      }
      const saved = await records.create(context, row, operation, digest, []);
      return saved.experiment;
    },
    async listExperiments(context, ids, skill) {
      return Promise.all((await records.list(context, ids, skill)).map(async record => {
        const allRows = record.runId ? await records.listCases(context, record.experiment.id) : [];
        const rows = sortReliabilityRows(record, allRows.filter(row => !row.superseded));
        const { plan } = record.experiment;
        if (plan.reliability) {
          // Use the report metric even when no dimensions are available. Extra judges never affect reliability.
          const value = isFrozenReliability(plan.reliability) ? summarizeReliability(plan.reliability, rows).reliability.value : null;
          return { ...record.experiment, state: status(record, rows), listSummary: {
            caseCount: expectedSlotCount(plan), overallScore: value === null ? null : Number((value * 100).toFixed(1)),
            partial: false, agentName: plan.agent,
            ...(record.cancelled && pendingHarborStop(allRows) && { cancellationPending: true }),
          } };
        }
        const report = overview(record, rows, allRows);
        const scores = report.results.map(result => result.status === 'scored' && result.maximum > result.minimum
          ? { status: 'scored' as const, score: result.humanScore ?? (result.score - result.minimum) * 100 / (result.maximum - result.minimum) }
          : { status: 'unscored' as const });
        const listSummary = summarizeExperimentList(report.experiment.state, expectedSlotCount(plan), scores);
        return { ...report.experiment, listSummary: { ...listSummary, agentName: plan.agent, cancellationPending: report.cancellationPending } };
      }));
    },
    async start(context, id, key) {
      const operation = keyValue(key);
      const row = await readExperiment(context, id);
      if (row.cancelled) throw changed();
      if (!row.runId) await readySelection(context, row.experiment.plan, row.manifest.adapterKey);
      const jobId = 'benchmark-job-' + randomUUID();
      const cases = row.runId ? [] : await harborJobs.prepare(context, row, runRows(row), jobId);
      return records.changeExperiment(context, id, (record) => {
        if (record.deletedAt) throw missing();
        if (record.runId) {
          if (record.startKey !== operation) throw benchmarkError('BENCHMARK_ALREADY_STARTED', 'conflict', 'This Benchmark has already started.');
          return { value: { id: record.runId } };
        }
        if (record.experiment.plan.caseIds.length !== row.experiment.plan.caseIds.length) throw changed();
        record.startKey = operation;
        record.runId = jobId;
        return { value: { id: record.runId }, added: cases };
      });
    },
    async overview(context, id, options) {
      const { record, rows, allRows } = await recordView(context, id);
      const report = overview(record, rows, allRows);
      if (!options?.includeBaseline || report.job?.state !== 'completed' || !report.results.length || record.experiment.plan.reliability || record.experiment.plan.agentSkill) return report;
      const baselineTrend = await records.baseline(context, record.experiment);
      return { ...report, ...(baselineTrend.length > 0 && { baselineTrend }) };
    },
    async cancel(context, id) {
      return records.changeExperiment(context, id, (record, rows, at) => {
        if (record.deletedAt) throw missing();
        if (!record.runId) throw benchmarkError('BENCHMARK_NOT_STARTED', 'conflict', 'Start the Benchmark before cancelling it.');
        if (rows.some(row => !fullySettled(row))) cancelExperiment(record, rows, at);
        return { value: overview(record, rows.filter(row => !row.superseded), rows) };
      });
    },
    async rename(context, id, name) {
      name = name.trim();
      if (!name || name.length > 120) throw benchmarkError('BENCHMARK_INVALID_INPUT', 'invalid-input', 'Enter an experiment name of up to 120 characters.');
      return records.changeExperiment(context, id, record => {
        if (record.deletedAt || record.experiment.plan.adapterKey !== 'harbor') throw missing();
        record.experiment.name = name;
        return { value: { name } };
      });
    },
    async remove(context, id) {
      return records.changeExperiment(context, id, (record, rows, at) => {
        if (record.experiment.plan.adapterKey !== 'harbor') throw missing();
        if (!record.deletedAt) {
          record.deletedAt = new Date(at).toISOString();
          cancelExperiment(record, rows, at);
        }
        return { value: { deleted: true as const, cancellationPending: pendingHarborStop(rows) } };
      });
    },
    removeCase: harborJobs.removeCase,
    async copy(context, id, environment, key) {
      const operation = 'copy:' + benchmarkFingerprint(keyValue(key));
      const digest = benchmarkFingerprint([id, environment]);
      const prior = await records.created?.(context, operation, digest);
      if (prior) return { id: prior.experiment.id, runId: prior.runId! };
      const source = await readExperiment(context, id);
      requireLegacyEvaluatorSnapshots(source);
      if (!environment) throw unavailable();
      const preparation = await records.getPreparation(context, environment.taskId);
      const plan = { ...source.experiment.plan, environment };
      if (preparation.state !== 'ready' || preparation.contextDigest !== environment.contextDigest ||
        preparation.contextDigest !== selectionDigest(plan.dataset, plan)) throw changed();
      await readySelection(context, plan, source.manifest.adapterKey);
      const row = draftRecord({ name: source.experiment.name, plan }, source.manifest);
      row.pinnedAgentSkill = source.pinnedAgentSkill;
      row.pinnedAdditionalEvaluators = source.pinnedAdditionalEvaluators;
      row.startKey = keyValue(key);
      row.runId = 'benchmark-job-' + randomUUID();
      const cases = await harborJobs.prepare(context, row, runRows(row), row.runId);
      const saved = await records.create(context, row, operation, digest, cases);
      return { id: saved.experiment.id, runId: saved.runId! };
    },
    async report(context, id, filter) {
      const { record, rows, allRows } = await recordView(context, id);
      const frozen = isFrozenReliability(record.experiment.plan.reliability) ? record.experiment.plan.reliability : null;
      if ((filter.condition || filter.class) && (!frozen
        || (filter.condition && filter.condition !== 'normal' && !(filter.condition in frozen.conditions))
        || (filter.class && !frozen.classes.includes(filter.class)))) {
        throw benchmarkError('CASE_CONDITION_FILTER_INVALID', 'invalid-input', 'The requested condition or class filter does not belong to this experiment.');
      }
      const items = rows.map(row => {
        const { outcome, primaryMetric, score } = row.result;
        // Earlier native Harbor verifications synthesized a warning for partial credit.
        const partial = row.harborAnchorId && outcome === 'warn' && primaryMetric?.key === 'reward' &&
          typeof primaryMetric.value === 'number' && primaryMetric.value > 0 && primaryMetric.value < 1 &&
          score === primaryMetric.value * 100;
        return { ...row.result, outcome: partial ? 'unknown' as const : outcome, row };
      });
      const complete = rows.filter(fullySettled).length;
      const outcomes: Record<BenchmarkVerdict, number> = { pass: 0, warn: 0, fail: 0, unknown: 0 };
      const scored = items.flatMap(item => item.score === null ? [] : [item.score]);
      const sum = scored.reduce((total, value) => total + value, 0);
      const rewards = items.flatMap(item => item.primaryMetric?.key === 'reward' && typeof item.primaryMetric.value === 'number'
        ? [item.primaryMetric.value] : []);
      const rewardSum = rewards.reduce((total, value) => total + value, 0);
      for (const item of items) if (settledBenchmarkCase(item)) outcomes[item.outcome ?? 'unknown']++;
      const total = expectedSlotCount(record.experiment.plan);
      const coverageRate = total ? Math.round((complete / total) * 100 * 100) / 100 : 0;
      const conditionClass = (condition: string | undefined) =>
        !condition || condition === 'normal' ? null : (frozen?.conditions[condition] ?? null);
      const matches = items.filter(item =>
        (!filter.status || filter.status === item.runStatus) &&
        (!filter.verdict || filter.verdict === (item.outcome ?? 'unknown')) &&
        (!filter.caseId || filter.caseId === item.caseId) &&
        (!filter.condition || filter.condition === item.row.reliability?.condition) &&
        (!filter.class || filter.class === conditionClass(item.row.reliability?.condition)));
      const page = filter.page ?? 1, pageSize = filter.pageSize ?? 50;
      const manifestCases = new Map(record.manifest.cases.map(item => [item.id, item]));
      const cases = matches.slice((page - 1) * pageSize, page * pageSize).map(({ row, ...item }) => {
        const source = manifestCases.get(row.datasetCaseId ?? item.caseId);
        if (record.manifest.adapterKey !== 'harbor') return { ...item, instruction: source?.input };
        const payload = source?.evaluationPayload;
        const metricDefinitions = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.metricDefinitions : undefined;
        const ready = !record.cancelled && retryReady(row, allRows);
        const traceStatus = item.execution.traceId ? undefined : row.enterpriseTrace
          ? row.additionalEvaluation?.state === 'pending' ? 'awaiting_jiuwen' as const : 'missing_trace' as const
          : item.traceStatus;
        const reliability = frozen && row.reliability ? {
          condition: row.reliability.condition,
          class: conditionClass(row.reliability.condition),
          repeat: row.reliability.repeat,
          evidence: row.reliabilityEvidence ?? null,
        } : null;
        return { ...item, ...additionalProgress(row),
          ...(row.datasetCaseId && { datasetCaseId: row.datasetCaseId }),
          instruction: source?.input,
          ...(metricDefinitions && { metricDefinitions }),
          traceStatus,
          canDelete: !frozen && !record.experiment.plan.agentSkill?.compare,
          reliability,
          canRerun: ready && item.execution.submissionSource !== 'imported',
          canRetryEvaluation: ready && Boolean(row.harborAnchorId && item.evaluation) &&
            ['evaluated', 'evaluation_failed'].includes(item.runStatus) &&
            row.executionArtifacts.some(file => file.ref && file.descriptor.name === harborTrialArtifactName) };
      });
      const result: BenchmarkReport = { experimentId: id, status: status(record, rows), outcomes,
        benchmark: { key: record.manifest.adapterKey, displayName: record.manifest.name, evaluatorKey: record.manifest.evaluatorKey },
        progress: { total, completed: complete, pending: total - complete, coverageRate },
        ...(rows.some(awaitingHarborTrace) && { traceLinksPending: true }),
        metrics: { primary: rewards.length ? { key: 'reward', value: rewardSum / rewards.length, numerator: rewardSum, denominator: rewards.length } :
          scored.length ? { key: 'benchmark.score', value: sum / scored.length,
          numerator: sum, denominator: scored.length } : null,
        averageScore: { value: scored.length ? sum / scored.length : null, count: scored.length } },
        ...(record.pinnedAgentSkill && record.experiment.plan.agentSkill && { agentSkill: skillSummary(record.pinnedAgentSkill, rows, record.experiment.plan.agentSkill) }),
        reliability: frozen ? summarizeReliability(frozen, rows) : null,
        cases, pagination: { page, pageSize, total: matches.length } };
      return result;
    },
    artifact: (context, artifactId, evaluationId) => callbacks.userArtifact(context, artifactId, evaluationId),
    reliabilityCatalog: context => loadCatalog(context.signal),
    faultModes: config.faultModes ?? (async () => {
      throw benchmarkError('BENCHMARK_FAULT_CATALOG_UNAVAILABLE', 'unavailable', 'Fault mode catalogue is unavailable.');
    }),
    async generateSkillSamples() {
      throw benchmarkError('BENCHMARK_SKILL_GENERATION_UNAVAILABLE', 'unavailable', 'Skill-generated Benchmark samples need a separate generation service.');
    },
  };

  return Object.assign(service, {
    feedback: createHarborFeedback(records, async (context, id) => {
      const { record, rows } = await recordView(context, id);
      if (record.experiment.plan.adapterKey !== 'harbor') throw missing();
      const caseIds = record.experiment.plan.reliability || record.experiment.plan.agentSkill?.compare
        ? rows.map(row => row.result.caseId)
        : record.experiment.plan.caseIds;
      return { cases: caseIds.map(id => ({ id })),
        results: overview(record, rows).results.flatMap(result => result.id ? [{ ...result, id: result.id }] : []) };
    }),
    deviceSocket,
    artifactUpload: { authenticate: callbacks.authenticate, prepareUpload: callbacks.prepareUpload },
    async downloadHarborJob(projectId: string, id: string, credential?: string) {
      const context = await callbacks.authenticate({ projectId, kind: 'execution', resourceId: id, credential });
      if (context.harborAnchorId !== id) throw missing();
      const locator = await records.lookup(projectId, 'execution', id);
      if (!locator) throw missing();
      return harborJobs.bundle(locator);
    },
    async completeHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, result: HarborJobResult) {
      return harborJobs.complete(await locateDevice(context, clientId, id), attempt, result);
    },
    async progressHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number, progress: HarborJobProgress) {
      return harborJobs.progress(await locateDevice(context, clientId, id), attempt, progress);
    },
    async completeHarborCase(context: WorkspaceContext, clientId: string, id: string, attempt: number,
      result: HarborCaseResult<BenchmarkExecutionCompletion>) {
      await callbacks.completeHarborCase(await locateDevice(context, clientId, result.runId), id, attempt, result.completion);
    },
    async renewHarborJob(context: WorkspaceContext, clientId: string, id: string, attempt: number) {
      if (id.startsWith('bp-') && records.changeHarborPreparation) {
        await records.changeHarborPreparation(context, id, ({ harbor, preparation }, current) => {
          if (harbor?.clientId === clientId && harbor.attempt === attempt && harbor.acknowledged &&
            preparation.state === 'checking' && (harbor.offeredUntil ?? 0) > current) {
            harbor.offeredUntil = Math.min(current + executionLeaseMs, harbor.expiresAt);
          }
        });
        return;
      }
      const locator = await locateDevice(context, clientId, id);
      const row = await records.getCase(locator);
      if (row.harborJob && !row.harborJob.finish && row.deviceDelivery?.acknowledgedAt !== undefined) await harborJobs.renew(locator, attempt);
    },
    async stopHarborJob(context: WorkspaceContext, clientId: string, active: { messageId: string; attempt: number }) {
      if (active.messageId.startsWith('bp-')) return false;
      const locator = await locateDevice(context, clientId, active.messageId);
      const row = await records.getCase(locator);
      return !!row.harborJob && row.deviceDelivery?.attempt === active.attempt &&
        (Boolean(row.harborJob.recovery) || row.harborJob.finish === 'failed' || row.harborJob.finish === 'cancelled' ||
          (await records.getExperiment(context, locator.experimentId)).cancelled === true);
    },
    async completeHarborPreparation(context: WorkspaceContext, clientId: string, id: string, attempt: number, result: HarborPreparationResult) {
      if (!id.startsWith('bp-') || !records.changeHarborPreparation) throw staleBenchmarkAttempt();
      return records.changeHarborPreparation(context, id, ({ harbor, preparation }, current) => {
        if (!harbor || harbor.clientId !== clientId || harbor.attempt !== attempt || !harbor.acknowledged) throw staleBenchmarkAttempt();
        if (preparation.state !== 'checking' || current >= harbor.expiresAt) return 'processed' as const;
        if ((harbor.offeredUntil ?? 0) <= current) throw staleBenchmarkAttempt();
        const expected = harbor.input.reliability;
        const issue = result.issue ?? (expected && (result.reliability?.protocol !== harborReliabilityProtocol
          ? 'DEVICE_HARBOR_RELIABILITY_PROTOCOL_UNSUPPORTED'
          : result.reliability.catalogVersion !== expected.catalogVersion
            ? 'DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH' : undefined));
        if (issue) {
          preparation.state = 'needs_action';
          preparation.message = 'The execution device could not prepare the selected Harbor environment.';
          preparation.issues = [{ code: issue, message: 'Check the selected Agent, model, Docker, and Harbor installation on the device.' }];
        } else {
          preparation.state = 'ready';
          preparation.message = 'The selected Harbor environment is ready.';
          preparation.issues = [];
        }
        return 'processed' as const;
      });
    },
    async retryHarborCase(context: WorkspaceContext, id: string, caseId: string, key: string) {
      const operation = benchmarkFingerprint([caseId, keyValue(key)]);
      const record = await readExperiment(context, id);
      const invalid = () => benchmarkError('HARBOR_CASE_RETRY_INVALID', 'conflict', 'The Harbor Case cannot be run again in its current state.');
      if (!record.experiment.plan.reliability && !record.experiment.plan.agentSkill?.compare && !record.experiment.plan.caseIds.includes(caseId)) throw invalid();
      const rows = await records.listCases(context, id);
      const prior = rows.find(row => row.retryKey === operation);
      if (prior?.harborJob) return { id: prior.harborJob.id, state: 'queued' as const };
      const selected = rows.find(row => row.result.caseId === caseId && !row.superseded);
      if (record.experiment.plan.adapterKey !== 'harbor' || record.cancelled || !selected ||
          selected.result.execution.submissionSource === 'imported' || !retryReady(selected, rows)) throw invalid();
      requireLegacyEvaluatorSnapshots(record);
      await readySelection(context, record.experiment.plan, record.manifest.adapterKey);
      const jobId = 'benchmark-job-' + randomUUID();
      const next = await harborJobs.prepare(context, record, runRows(record).filter(row => row.result.caseId === caseId), jobId);
      next[0].retryKey = operation;
      return records.changeExperiment(context, id, (current, saved) => {
        const existing = saved.find(row => row.retryKey === operation);
        if (existing?.harborJob) return { value: { id: existing.harborJob.id, state: 'queued' as const } };
        const source = saved.find(row => row.result.execution.runId === selected.result.execution.runId);
        if (!source || current.cancelled || !retryReady(source, saved)) throw invalid();
        source.superseded = true;
        return { value: { id: jobId, state: 'queued' as const }, added: next };
      });
    },
    async retryHarborResult(context: WorkspaceContext, id: string, resultId: string, key: string) {
      const operation = benchmarkFingerprint(keyValue(key));
      const legacyOperation = benchmarkFingerprint([resultId, key]);
      const invalid = () => benchmarkError('HARBOR_EVALUATION_RETRY_INVALID', 'conflict', 'The Harbor evaluation cannot be retried in its current state.');
      function receipt(record: NativeBenchmarkExperiment, rows: readonly NativeBenchmarkCase[]) {
        if (record.deletedAt) throw missing();
        for (const row of rows) {
          const saved = row.harborEvaluationRetries?.[operation];
          if (saved && typeof saved !== 'string') {
            if (saved.resultId !== resultId) {
              throw benchmarkError('BENCHMARK_IDEMPOTENCY_CONFLICT', 'conflict', 'The operation key was already used with different input.');
            }
            return { id: saved.id, state: 'queued' as const };
          }
          const legacy = row.harborEvaluationRetries?.[legacyOperation];
          if (typeof legacy === 'string') return { id: legacy, state: 'queued' as const };
        }
        if (!config.harbor || record.cancelled || record.experiment.plan.adapterKey !== 'harbor') throw invalid();
      }
      function supplementalTarget(record: NativeBenchmarkExperiment, rows: readonly NativeBenchmarkCase[]) {
        const row = rows.find(row => !row.superseded && row.additionalEvaluation?.results.some(result =>
          harborAdditionalResultId(row.result.execution.runId, result.evaluator) === resultId));
        const work = row?.additionalEvaluation;
        if (!row || !config.additionalEvaluation || !work || work.state !== 'completed' || !retryReady(row, rows)) throw invalid();
        requireLegacyEvaluatorSnapshots(record, work.results.filter(result =>
          harborAdditionalResultId(row.result.execution.runId, result.evaluator) === resultId).map(result => result.evaluator));
        return { supplemental: row, work };
      }
      const additional = resultId.startsWith('harbor-result-');
      if (additional && config.additionalEvaluation) {
        const record = await readExperiment(context, id);
        const rows = await records.listCases(context, id);
        const saved = receipt(record, rows);
        if (saved) return saved;
        supplementalTarget(record, rows);
        await prepareGrading(config.additionalEvaluation.evaluators);
      }
      return records.changeExperiment(context, id, (record, rows) => {
        const previous = receipt(record, rows);
        if (previous) return { value: previous };
        if (additional) {
          const { supplemental, work } = supplementalTarget(record, rows);
          const retryId = 'be-' + randomUUID();
          (supplemental.harborEvaluationRetries ??= {})[operation] = { resultId, id: retryId };
          work.results = work.results.filter(result => harborAdditionalResultId(supplemental.result.execution.runId, result.evaluator) !== resultId);
          restartHarborAdditionalEvaluation(supplemental, work, now());
          if (record.feedback) delete record.feedback.scores[resultId];
          return { value: { id: retryId, state: 'queued' as const } };
        }
        const row = rows.find(row => !row.superseded && row.result.evaluation?.evaluationId === resultId);
        if (!row?.harborAnchorId || !['evaluated', 'evaluation_failed'].includes(row.result.runStatus) || !retryReady(row, rows) ||
            !row.executionArtifacts.some(file => file.ref && file.descriptor.name === harborTrialArtifactName)) throw invalid();
        const evaluationId = 'be-' + randomUUID();
        (row.harborEvaluationRetries ??= {})[operation] = { resultId, id: evaluationId };
        if (row.executionReceipt) row.executionReceipt.evaluationRunId ??= row.result.evaluation!.evaluationId;
        row.result.evaluation = { evaluationId, status: 'queued' };
        row.result.runStatus = 'submitted';
        if (row.result.timing) {
          row.result.timing.stageStartedAt = now();
          row.result.timing.finishedAt = undefined;
        }
        row.result.failure = null;
        delete row.result.agentIssue;
        row.result.summary = null;
        row.result.outcome = null;
        row.result.score = null;
        row.result.primaryMetric = null;
        row.result.nativeMetrics = null;
        row.result.evidenceArtifacts = [];
        row.reliabilityEvidence = undefined;
        row.evaluationReceipt = undefined;
        row.evaluationDeadline = undefined;
        row.dispatchAttempts = undefined;
        row.dispatchAccepted = undefined;
        row.dispatchTicket = undefined;
        row.dispatchLeaseExpiresAt = undefined;
        row.availableAt = now();
        return { value: { id: evaluationId, state: 'queued' as const } };
      });
    },
    async work(projectId: string, signal?: AbortSignal) {
      const locator = await records.due(projectId);
      if (!locator) return false;
      await callbacks.process(locator, signal);
      return true;
    },
    workHarbor: harborJobs.recover,
    workAdditional: createHarborAdditionalWorker(records, config.additionalEvaluation, config.reporter, config.harborWorkerLeaseMs),
  });
}
