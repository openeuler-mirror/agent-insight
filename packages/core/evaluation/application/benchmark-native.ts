import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DeviceLifecycleService } from '../../foundation/device-management/device-lifecycle-service';
import { benchmarkAdapterKeyPattern, deviceBenchmarkKind, isBenchmarkArtifactName } from '../../foundation/device-protocol/benchmark-execution';
import type { ArtifactStore } from '../../foundation/storage';
import type {
  BenchmarkArtifactAdmission, BenchmarkCaseResult, BenchmarkDataset, BenchmarkDeviceJob, BenchmarkDeviceSocket,
  BenchmarkDraft, BenchmarkEnvironment, BenchmarkEvaluationDispatch,
  BenchmarkExperimentOverview, BenchmarkManifest, BenchmarkReport, BenchmarkSelection, BenchmarkService, BenchmarkVerdict,
} from '../interfaces/benchmark-service';
import { benchmarkError } from '../validation/benchmark-input';
import { benchmarkFingerprint, settledBenchmarkCase, stableBenchmarkJson } from './benchmark';
import { summarizeExperimentList } from './experiment-list';
import { benchmarkDeviceState, createNativeBenchmarkCallbacks, failBenchmarkExecutionTimeout, staleBenchmarkAttempt } from './benchmark-native-callbacks';
import type { BenchmarkCaseLocator, NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords } from './benchmark-native-records';

const experimentPrefix = 'benchmark-native-';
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
  return structuredClone(manifest);
}

function keyValue(key: string) {
  if (!/^[!-~]{1,256}$/.test(key) || key.includes(',')) {
    throw benchmarkError('BENCHMARK_INVALID_OPERATION_KEY', 'invalid-input', 'Provide a valid Idempotency-Key.');
  }
  return key;
}

function publicDataset(manifest: BenchmarkManifest): BenchmarkDataset {
  return {
    id: manifest.id, revision: manifest.revision, digest: benchmarkFingerprint(manifest), datasetKind: 'benchmark',
    name: manifest.name, readOnly: true, description: '', targetAgent: '', targetSkill: '', tags: [], fields: [],
    caseCount: manifest.cases.length, createdAt: manifest.createdAt, updatedAt: manifest.createdAt,
    benchmark: { adapterKey: manifest.adapterKey, evaluatorKey: manifest.evaluatorKey, displayName: manifest.name, status: 'ready' },
    cases: manifest.cases.map(({ id, externalCaseId, input }) => ({
      id, externalCaseId, input, expectedOutput: '', evaluationFocus: '', tags: [], trajectory: '', values: {},
    })),
  };
}

function status(record: NativeBenchmarkExperiment, rows: readonly NativeBenchmarkCase[]) {
  if (record.cancelled) return 'cancelled' as const;
  if (!record.runId) return 'draft' as const;
  if (rows.every(row => settledBenchmarkCase(row.result))) return 'completed' as const;
  return rows.some(row => row.result.runStatus !== 'pending') ? 'running' as const : 'queued' as const;
}

function runRows(record: NativeBenchmarkExperiment): NativeBenchmarkCase[] {
  const ids = new Set(record.experiment.plan.caseIds);
  return record.manifest.cases.filter(item => ids.has(item.id)).map(item => ({
    result: {
      caseId: item.id, externalCaseId: item.externalCaseId, runStatus: 'pending', outcome: null, score: null,
      summary: null, primaryMetric: null, nativeMetrics: null, execution: { runId: 'br-' + randomUUID(), submissionSource: null, traceId: null },
      submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
    },
    executionArtifacts: [], evaluationArtifacts: [], availableAt: Date.now(),
  }));
}

export interface NativeBenchmarkConfig {
  records: NativeBenchmarkRecords;
  artifacts: ArtifactStore;
  manifest: BenchmarkManifest;
  signingKey: string;
  devices: Pick<DeviceLifecycleService, 'listRegistered'>;
  dispatchEvaluation?: (task: BenchmarkEvaluationDispatch, signal?: AbortSignal) => Promise<void>;
  reporter?: (error: unknown) => void;
  faultModes?: BenchmarkService['faultModes'];
  deviceLeaseMs?: number;
  now?: () => number;
}

export function createNativeBenchmark(config: NativeBenchmarkConfig): BenchmarkService & {
  readonly deviceSocket: BenchmarkDeviceSocket;
  readonly artifactUpload: BenchmarkArtifactAdmission;
  claimDevice(context: WorkspaceContext, clientId: string): Promise<{ items: BenchmarkDeviceJob[] }>;
  work(projectId: string): Promise<boolean>;
} {
  if (Buffer.byteLength(config.signingKey) < 32) throw new Error('Benchmark callback signing key must contain at least 32 bytes.');
  const { records, manifest, devices, now = Date.now, deviceLeaseMs = 30_000 } = config;
  const dataset = publicDataset(manifest);
  if (!config.dispatchEvaluation) dataset.benchmark.status = 'evaluator_unavailable';
  const asset = { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
  const callbacks = createNativeBenchmarkCallbacks(config);

  function executionJob(record: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator, row: NativeBenchmarkCase): BenchmarkDeviceJob {
    const { plan } = record.experiment;
    const source = record.manifest.cases.find(candidate => candidate.id === row.result.caseId)!;
    return { runId: locator.id, caseId: source.id, externalCaseId: source.externalCaseId,
      adapterKey: plan.adapterKey, agent: plan.agent, model: plan.model, timeoutSeconds: plan.timeoutSeconds, input: source.input,
      payload: source.executionPayload, callbackToken: callbacks.token(locator.context.projectId, 'execution', locator.id) };
  }

  async function locateDevice(context: WorkspaceContext, clientId: string, messageId: string) {
    const locator = await records.lookup(context.projectId, 'execution', messageId, context.requestId);
    if (!locator || locator.clientId !== clientId || locator.context.principalId !== context.principalId ||
        locator.context.workspaceId !== context.workspaceId) throw missing();
    return { ...locator, context };
  }

  const deviceSocket: BenchmarkDeviceSocket = {
    register: (context, clientId) => records.recordPoll(context, clientId),
    refresh: (context, clients) => records.refreshDevices(context, clients),
    readyClients: (context, clients) => records.readySocketClients(context, clients, now()),
    async claim(context, clientId) {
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
      const locator = await locateDevice(context, clientId, messageId);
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
          row.availableAt = row.executionDeadline = current + record.experiment.plan.timeoutSeconds * 1000 + 60_000;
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

  async function targets(context: WorkspaceContext) {
    const [registered, workers] = await Promise.all([devices.listRegistered(context), records.activeDevices(context)]);
    return registered.flatMap(device => device.platforms.map(platform => {
      const missingCapabilities = device.status !== 'online' || !workers.has(device.id) ? ['benchmark-worker'] : [];
      const unavailableReasons = config.dispatchEvaluation ? [] : ['BENCHMARK_EVALUATOR_UNAVAILABLE'];
      const ready = missingCapabilities.length === 0 && unavailableReasons.length === 0;
      return { clientId: device.id, name: device.name, hostname: device.hostname, platform: platform.id,
        agents: [platform.id], models: platform.models ?? [], ready, canPrepare: ready,
        unavailableReasons, missingCapabilities, parameterDefinitions: [] };
    }));
  }

  function selectionDigest(targetAsset: typeof asset, selection: BenchmarkSelection) {
    const { caseIds, clientId, platform, agent, model, timeoutSeconds, concurrency, agentOptions } = selection;
    return benchmarkFingerprint([targetAsset, { caseIds, clientId, platform, agent, model, timeoutSeconds, concurrency, agentOptions }]);
  }

  function validateCases(selected: BenchmarkSelection, source: BenchmarkManifest) {
    const cases = new Set(source.cases.map(row => row.id));
    if (selected.caseIds.some(caseId => !cases.has(caseId)) || selected.agentOptions) throw changed();
  }

  async function selectionReady(context: WorkspaceContext, selection: BenchmarkSelection) {
    const target = (await targets(context)).find(item => item.clientId === selection.clientId && item.platform === selection.platform);
    return !!target?.ready && target.agents.some(agent => agent === selection.agent) &&
      (!selection.model || target.models.includes(selection.model));
  }

  async function readySelection(context: WorkspaceContext, selection: BenchmarkSelection) {
    if (!await selectionReady(context, selection)) throw unavailable();
  }

  async function recordView(context: WorkspaceContext, id: string): Promise<{ record: NativeBenchmarkExperiment; rows: NativeBenchmarkCase[] }> {
    const record = await records.getExperiment(context, id);
    const rows = record.runId ? await records.listCases(context, id) : [];
    return { record, rows };
  }

  function overview(record: NativeBenchmarkExperiment, rows: NativeBenchmarkCase[]): BenchmarkExperimentOverview {
    const state = status(record, rows);
    const results: BenchmarkExperimentOverview['results'] = rows.flatMap(({ result }) =>
      result.runStatus === 'evaluated' && result.score !== null ? [{
        caseId: result.caseId, status: 'scored', score: result.score, minimum: 0, maximum: 100,
        evaluator: { key: record.manifest.evaluatorKey, version: '1' },
      }] : []);
    return { experiment: { ...record.experiment, state }, results,
      ...(record.runId && state !== 'draft' && { job: { id: record.runId, state,
        completedCases: rows.filter(row => settledBenchmarkCase(row.result)).length, totalCases: rows.length } }) };
  }

  function draftRecord(draft: BenchmarkDraft, source = manifest): NativeBenchmarkExperiment {
    const selected = new Set(draft.plan.caseIds);
    return { manifest: { ...source, cases: source.cases.filter(item => selected.has(item.id)) }, experiment: { ...draft, id: experimentPrefix + randomUUID(),
      createdAt: new Date().toISOString(), state: 'draft' } };
  }

  const service: BenchmarkService = {
    callbacks,
    async dataset(_context, revision) {
      if (revision !== undefined && revision !== asset.revision) throw missing();
      return structuredClone(dataset);
    },
    recognizesDataset: id => id === asset.id,
    recognizesExperiment: id => id.startsWith(experimentPrefix),
    async targets(context, id, revision) {
      if (id !== asset.id || revision !== asset.revision) throw missing();
      return { benchmarkKey: manifest.adapterKey, items: await targets(context) };
    },
    async prepare(context, input) {
      const source = 'sourceExperimentId' in input;
      if (source && !service.recognizesExperiment(input.sourceExperimentId) || !source && input.datasetId !== asset.id) {
        return { state: 'skipped' };
      }
      const prior = source ? await records.getExperiment(context, input.sourceExperimentId) : undefined;
      const selection = prior?.experiment.plan ?? input as BenchmarkSelection;
      const targetAsset = prior?.experiment.plan.dataset ?? asset;
      if (!source && (input.datasetRevision && input.datasetRevision !== targetAsset.revision ||
        input.datasetDigest && input.datasetDigest !== targetAsset.digest)) throw changed();
      validateCases(selection, prior?.manifest ?? manifest);
      const contextDigest = selectionDigest(targetAsset, selection);
      const taskId = 'bp-' + benchmarkFingerprint([context.projectId, context.workspaceId, context.principalId, input.requestId]).slice(7);
      let preparation: BenchmarkEnvironment = { taskId, contextDigest, state: 'ready',
        message: 'A registered Benchmark worker and an evaluator endpoint are configured.', issues: [] };
      if (!await selectionReady(context, selection)) {
        preparation = { taskId, contextDigest, state: 'needs_action', message: 'Benchmark worker or evaluator is unavailable.',
          issues: [{ code: 'BENCHMARK_ENVIRONMENT_NOT_READY', message: 'Start the registered Benchmark worker and configure its evaluator.' }] };
      }
      return records.createPreparation(context, preparation, benchmarkFingerprint(input));
    },
    preparation: records.getPreparation,
    async create(context, draft, key) {
      const { plan } = draft;
      if (benchmarkFingerprint(plan.dataset) !== benchmarkFingerprint(asset) ||
        plan.adapterKey !== manifest.adapterKey || plan.evaluatorKey !== manifest.evaluatorKey ||
        plan.executionProfileDigest || plan.additionalEvaluators?.length) throw changed();
      validateCases(plan, manifest);
      if (!plan.environment) throw unavailable();
      const preparation = await records.getPreparation(context, plan.environment.taskId);
      if (preparation.state !== 'ready' || preparation.contextDigest !== plan.environment.contextDigest ||
        preparation.contextDigest !== selectionDigest(asset, plan)) throw changed();
      const row = await records.create(context, draftRecord(draft), 'create:' + benchmarkFingerprint(keyValue(key)), benchmarkFingerprint(draft), []);
      return row.experiment;
    },
    async listExperiments(context, ids) {
      return Promise.all((await records.list(context, ids)).map(async record => {
        const rows = record.runId ? await records.listCases(context, record.experiment.id) : [];
        const state = status(record, rows);
        const { plan } = record.experiment;
        const listSummary = summarizeExperimentList(state, plan.caseIds.length, rows.map(({ result }) =>
          result.runStatus === 'evaluated' && result.score !== null
            ? { status: 'scored', score: result.score } : { status: 'unscored' }));
        return { ...record.experiment, state, listSummary: { ...listSummary, agentName: plan.agent } };
      }));
    },
    async start(context, id, key) {
      const operation = keyValue(key);
      const row = await records.getExperiment(context, id);
      if (!row.runId) await readySelection(context, row.experiment.plan);
      return records.changeExperiment(context, id, (record) => {
        if (record.runId) {
          if (record.startKey !== operation) throw benchmarkError('BENCHMARK_ALREADY_STARTED', 'conflict', 'This Benchmark has already started.');
          return { value: { id: record.runId } };
        }
        record.startKey = operation;
        record.runId = 'benchmark-job-' + randomUUID();
        return { value: { id: record.runId }, added: runRows(record) };
      });
    },
    async overview(context, id, options) {
      const { record, rows } = await recordView(context, id);
      const report = overview(record, rows);
      if (!options?.includeBaseline || report.job?.state !== 'completed' || !report.results.length) return report;
      const baselineTrend = await records.baseline(context, record.experiment);
      return { ...report, ...(baselineTrend.length > 0 && { baselineTrend }) };
    },
    async cancel(context, id) {
      return records.changeExperiment(context, id, (record, rows) => {
        if (!record.runId) throw benchmarkError('BENCHMARK_NOT_STARTED', 'conflict', 'Start the Benchmark before cancelling it.');
        if (rows.some(row => !settledBenchmarkCase(row.result))) {
          record.cancelled = true;
          for (const row of rows) {
            if (settledBenchmarkCase(row.result)) continue;
            row.result.runStatus = 'cancelled';
            if (row.result.evaluation) row.result.evaluation.status = 'cancelled';
          }
        }
        return { value: overview(record, rows) };
      });
    },
    async copy(context, id, environment, key) {
      const source = await records.getExperiment(context, id);
      if (!environment) throw unavailable();
      const preparation = await records.getPreparation(context, environment.taskId);
      const plan = { ...source.experiment.plan, environment };
      if (preparation.state !== 'ready' || preparation.contextDigest !== environment.contextDigest ||
        preparation.contextDigest !== selectionDigest(plan.dataset, plan)) throw changed();
      await readySelection(context, plan);
      const row = draftRecord({ name: source.experiment.name, plan }, source.manifest);
      row.startKey = keyValue(key);
      row.runId = 'benchmark-job-' + randomUUID();
      const saved = await records.create(context, row, 'copy:' + benchmarkFingerprint(key), benchmarkFingerprint([id, environment]), runRows(row));
      return { id: saved.experiment.id, runId: saved.runId! };
    },
    async report(context, id, filter) {
      const { record, rows } = await recordView(context, id);
      const items = rows.map(row => row.result);
      const complete = items.filter(settledBenchmarkCase).length;
      const outcomes: Record<BenchmarkVerdict, number> = { pass: 0, warn: 0, fail: 0, unknown: 0 };
      const scored = items.flatMap(item => item.score === null ? [] : [item.score]);
      const sum = scored.reduce((total, value) => total + value, 0);
      for (const item of items) if (settledBenchmarkCase(item)) outcomes[item.outcome ?? 'unknown']++;
      const total = record.experiment.plan.caseIds.length;
      const coverageRate = total ? Math.round((complete / total) * 100 * 100) / 100 : 0;
      const matches = items.filter(item => (!filter.status || filter.status === item.runStatus) &&
        (!filter.verdict || filter.verdict === (item.outcome ?? 'unknown')) && (!filter.caseId || filter.caseId === item.caseId));
      const page = filter.page ?? 1, pageSize = filter.pageSize ?? 50;
      const result: BenchmarkReport = { experimentId: id, status: status(record, rows), outcomes,
        benchmark: { key: record.manifest.adapterKey, displayName: record.manifest.name, evaluatorKey: record.manifest.evaluatorKey },
        progress: { total, completed: complete, pending: total - complete, coverageRate },
        metrics: { primary: scored.length ? { key: 'benchmark.score', value: sum / scored.length,
          numerator: sum, denominator: scored.length } : null,
        averageScore: { value: scored.length ? sum / scored.length : null, count: scored.length } },
        cases: matches.slice((page - 1) * pageSize, page * pageSize), pagination: { page, pageSize, total: matches.length } };
      return result;
    },
    artifact: (context, artifactId, evaluationId) => callbacks.userArtifact(context, artifactId, evaluationId),
    faultModes: config.faultModes ?? (async () => {
      throw benchmarkError('BENCHMARK_FAULT_CATALOG_UNAVAILABLE', 'unavailable', 'Fault mode catalogue is unavailable.');
    }),
    async generateSkillSamples() {
      throw benchmarkError('BENCHMARK_SKILL_GENERATION_UNAVAILABLE', 'unavailable', 'Skill-generated Benchmark samples need a separate generation service.');
    },
  };

  return Object.assign(service, {
    deviceSocket,
    artifactUpload: { authenticate: callbacks.authenticate, prepareUpload: callbacks.prepareUpload },
    async claimDevice(context: WorkspaceContext, clientId: string) {
      await records.recordPoll(context, clientId);
      const current = now();
      const item = await records.claimExecution(context, clientId, 'legacy', current, (row, record, locator) => {
        const { result } = row;
        if (row.deviceDelivery || record.cancelled || settledBenchmarkCase(result) || result.runStatus === 'submitted') return;
        if (result.runStatus === 'pending') {
          row.availableAt = row.executionDeadline = current + record.experiment.plan.timeoutSeconds * 1000 + 60_000;
          result.runStatus = 'dispatching';
        } else if (!row.executionDeadline || row.executionDeadline <= current) return;
        return executionJob(record, locator, row);
      });
      return { items: item ? [item] : [] };
    },
    async work(projectId: string) {
      const locator = await records.due(projectId);
      if (!locator) return false;
      await callbacks.process(locator);
      return true;
    },
  });
}
