import { summarizeExperimentList } from '../application/experiment-list';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { benchmarkError } from '../validation/benchmark-input';
import type {
  BenchmarkArtifactContent, BenchmarkCaseResult, BenchmarkDataset, BenchmarkDraft, BenchmarkEnvironment,
  BenchmarkExperiment, BenchmarkExperimentOverview, BenchmarkReport, BenchmarkReportFilter, BenchmarkSelection,
  BenchmarkService, BenchmarkTarget, BenchmarkVerdict, PreparationReference, SkillBenchmarkSamples,
} from '../interfaces/benchmark-service';
import type { EvaluationAsset } from '../interfaces/evaluation-service';

import {
  benchmarkCaseSettled, benchmarkSha256 as sha256, canonicalBenchmarkJson as canonical,
  createBenchmarkCallbackMock,
} from './benchmark-callback-mock';
import type { BenchmarkCallbackMockConfig } from '../interfaces/internal/benchmark-callback-mock';

const idPrefix = 'benchmark-mock-';
const datasetId = idPrefix + 'dataset';
const experimentPrefix = idPrefix + 'experiment-';
const metricKey = 'mock.pass';

const official = {
  adapterKey: 'benchmark:mock', evaluatorKey: 'benchmark:mock-evaluator',
  displayName: 'Benchmark Mock', status: 'ready',
} as const;
const cases = [
  { id: 'benchmark-mock-case-1', externalCaseId: 'BM-001', input: 'Summarize the demonstration document.' },
  { id: 'benchmark-mock-case-2', externalCaseId: 'BM-002', input: 'Check the completeness of the demonstration output.' },
].map(row => ({ ...row, expectedOutput: '', evaluationFocus: 'Benchmark Mock fixture', tags: [], trajectory: '', values: {} }));

const pinnedDataset = { id: datasetId, revision: '1', digest: sha256(canonical({ cases, official })) };
const target: BenchmarkTarget = {
  clientId: idPrefix + 'device', name: 'Benchmark Mock device', hostname: 'benchmark-mock', platform: 'opencode',
  agents: ['benchmark-mock-agent'], models: ['benchmark-mock-model'], ready: false, canPrepare: true,
  unavailableReasons: [], missingCapabilities: [],
  parameterDefinitions: [{
    runtimeKey: 'benchmark-mock-runtime', displayName: 'Benchmark Mock runtime', definitionDigest: sha256('benchmark-mock-runtime-v1'),
    targets: [{ platform: 'opencode', agent: 'benchmark-mock-agent' }],
    parameters: [{ key: 'seed', label: 'Seed', type: 'integer', default: 7 }],
    presets: [{ key: 'default', label: 'Default', values: { seed: 7 } }],
  }],
};

interface Preparation {
  ref: PreparationReference;
  createdAt: number;
}

interface RunCase {
  result: BenchmarkCaseResult;
}

interface BenchmarkRun {
  id: string;
  startedAt: number;
  cancelled: boolean;
  cases: RunCase[];
}

interface ExperimentRecord {
  experiment: BenchmarkExperiment;
  run?: BenchmarkRun;
}

interface Receipt<T> {
  fingerprint: string;
  value: T;
}

type Asset = { owner: string; experimentId: string; evaluationId?: string; content: BenchmarkArtifactContent };

const notFound = () => benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');
const notReady = () => benchmarkError('BENCHMARK_ENVIRONMENT_NOT_READY', 'conflict', 'Prepare the selected Benchmark environment before starting.', true);
const changed = () => benchmarkError('BENCHMARK_SELECTION_CHANGED', 'conflict', 'The Benchmark dataset or execution selection has changed.');

function validateOperationKey(key: string) {
  if (!/^[!-~]{1,256}$/.test(key) || key.includes(',')) {
    throw benchmarkError('BENCHMARK_INVALID_OPERATION_KEY', 'invalid-input', 'Provide a valid Idempotency-Key.');
  }
}

function once<T>(receipts: Map<string, Receipt<T>>, key: string, parameters: unknown, run: () => T): T {
  const fingerprint = canonical(parameters);
  const before = receipts.get(key);
  if (before) {
    if (before.fingerprint !== fingerprint) {
      throw benchmarkError('BENCHMARK_IDEMPOTENCY_CONFLICT', 'conflict', 'The operation key was already used with different input.');
    }
    return before.value;
  }
  const value = run();
  receipts.set(key, { fingerprint, value });
  return value;
}

function scope(context: WorkspaceContext) {
  return JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
}

function selectionDigest(dataset: EvaluationAsset, selection: BenchmarkSelection) {
  const { caseIds, clientId, platform, agent, model, timeoutSeconds, concurrency, agentOptions } = selection;
  return sha256(canonical({
    dataset, caseIds, clientId, platform, agent, model: model || target.models[0], timeoutSeconds, concurrency, agentOptions,
  }));
}

function checkSelection(selection: BenchmarkSelection) {
  if (selection.timeoutSeconds === undefined || selection.timeoutSeconds > 3600) {
    throw benchmarkError('BENCHMARK_INVALID_INPUT', 'invalid-input', 'Invalid Benchmark field: timeoutSeconds');
  }
  const runtime = target.parameterDefinitions[0];
  const { agentOptions } = selection;
  if (selection.clientId !== target.clientId || selection.platform !== target.platform ||
      !target.agents.includes(selection.agent) || (!!selection.model && !target.models.includes(selection.model)) ||
      selection.caseIds.some(id => !cases.some(item => item.id === id)) ||
      (agentOptions && (agentOptions.runtimeKey !== runtime.runtimeKey || agentOptions.definitionDigest !== runtime.definitionDigest))) {
    throw changed();
  }
}

function artifactContent(name: string, text: string, audience?: string): BenchmarkArtifactContent {
  const bytes = Buffer.from(text, 'utf8');
  return {
    artifact: {
      artifactId: idPrefix + 'artifact-' + randomUUID(), name, mediaType: 'text/plain',
      sha256: sha256(bytes), sizeBytes: bytes.byteLength,
      ...(audience && { kind: 'report', evidenceSource: audience }),
    },
    bytes,
  };
}

export function createBenchmarkMock(config: {
  now?: () => number;
  preparingMs?: number;
  runningMs?: number;
  callbacks?: BenchmarkCallbackMockConfig;
} = {}): BenchmarkService {
  const now = config.now ?? Date.now;
  const callbacks = config.callbacks && createBenchmarkCallbackMock(config.callbacks);
  const preparingMs = config.preparingMs ?? 2_000;
  const runningMs = config.runningMs ?? 2_500;
  const createdAt = new Date(now()).toISOString();
  const dataset: BenchmarkDataset = {
    ...pinnedDataset, name: official.displayName, description: 'Synthetic cases for Benchmark interface verification.',
    benchmark: { ...official, supportsAdditionalEvaluators: true }, readOnly: true, datasetKind: 'benchmark', targetAgent: '', targetSkill: '',
    tags: ['mock'], caseCount: cases.length, fields: [], cases, createdAt, updatedAt: createdAt,
  };

  const preparationRequests = new Map<string, Receipt<Preparation>>();
  const preparations = new Map<string, { owner: string; task: Preparation }>();
  const createRequests = new Map<string, Receipt<BenchmarkExperiment>>();
  const startRequests = new Map<string, Receipt<{ id: string }>>();
  const copyRequests = new Map<string, Receipt<{ id: string; runId: string }>>();
  const experiments = new Map<string, { owner: string; record: ExperimentRecord }>();
  const assets = new Map<string, Asset>();
  const generatedSkills = new Map<string, { routing: string[]; outcome: boolean }>();

  function findRecord(context: WorkspaceContext, id: string) {
    const data = experiments.get(id);
    if (!data || data.owner !== scope(context)) throw notFound();
    return data.record;
  }

  function findPreparation(context: WorkspaceContext, id: string) {
    const data = preparations.get(id);
    if (!data || data.owner !== scope(context)) throw notFound();
    return data.task;
  }

  function preparationView(task: Preparation): BenchmarkEnvironment {
    const elapsed = now() - task.createdAt;
    const state = elapsed >= preparingMs ? 'ready' : elapsed >= preparingMs / 3 ? 'preparing' : 'checking';
    const message = {
      checking: 'Benchmark Mock: checking the selected execution target.',
      preparing: 'Benchmark Mock: preparing the selected execution target.',
      ready: 'Benchmark Mock: the selected execution target is ready.',
    };
    return { ...task.ref, state, message: message[state], issues: [] };
  }

  function requirePreparation(context: WorkspaceContext, plan: BenchmarkDraft['plan']) {
    checkSelection(plan);
    if (!plan.environment) throw notReady();
    const task = findPreparation(context, plan.environment.taskId);
    if (plan.environment.contextDigest !== task.ref.contextDigest || selectionDigest(plan.dataset, plan) !== task.ref.contextDigest) {
      throw changed();
    }
    if (preparationView(task).state !== 'ready') throw notReady();
  }

  function runState(run: BenchmarkRun) {
    if (run.cancelled) return 'cancelled';
    if (callbacks) {
      const rows = run.cases.map(item => item.result);
      if (rows.every(benchmarkCaseSettled)) return 'completed';
      return rows.some(row => row.runStatus !== 'pending') ? 'running' : 'queued';
    }
    const elapsed = now() - run.startedAt;
    return elapsed >= runningMs ? 'completed' : elapsed >= runningMs / 4 ? 'running' : 'queued';
  }

  function experimentView(record: ExperimentRecord): BenchmarkExperiment {
    return { ...record.experiment, state: record.run ? runState(record.run) : 'draft' };
  }

  function createRecord(context: WorkspaceContext, draft: BenchmarkDraft) {
    if (canonical(draft.plan.dataset) !== canonical(pinnedDataset) || draft.plan.adapterKey !== official.adapterKey ||
        draft.plan.evaluatorKey !== official.evaluatorKey) throw changed();
    requirePreparation(context, draft.plan);
    const experiment: BenchmarkExperiment = {
      ...structuredClone(draft), id: experimentPrefix + randomUUID(), createdAt: new Date(now()).toISOString(), state: 'draft',
    };
    const record: ExperimentRecord = { experiment };
    experiments.set(experiment.id, { owner: scope(context), record });
    return record;
  }

  function createRun(context: WorkspaceContext, record: ExperimentRecord) {
    const experimentId = record.experiment.id;
    const run: BenchmarkRun = {
      id: idPrefix + 'run-' + randomUUID(), startedAt: now(), cancelled: false,
      cases: [],
    };
    run.cases = record.experiment.plan.caseIds.map(caseId => {
      const example = cases.find(item => item.id === caseId)!;
      const runId = idPrefix + 'case-' + randomUUID();
      if (callbacks) {
        const result: BenchmarkCaseResult = {
          caseId, externalCaseId: example.externalCaseId, runStatus: 'pending',
          outcome: null, score: null, summary: null, primaryMetric: null, nativeMetrics: null,
          execution: { runId, submissionSource: null, traceId: null },
          submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
        };
        callbacks.register({ owner: scope(context), projectId: context.projectId, cancelled: () => run.cancelled }, result);
        return { result };
      }
      const passed = example.id === cases[0].id;
      const evaluationId = idPrefix + 'evaluation-' + randomUUID();
      const submission = artifactContent('submission.txt', 'Benchmark Mock\n' + example.input);
      const evidence = artifactContent('evaluation.txt', 'Benchmark Mock\n' + (passed ? 'Pass' : 'Fail'), 'mock');
      const associated = { owner: scope(context), experimentId };
      assets.set(submission.artifact.artifactId, { ...associated, content: submission });
      assets.set(evidence.artifact.artifactId, { ...associated, content: evidence, evaluationId });
      return {
        result: {
          caseId, externalCaseId: example.externalCaseId, runStatus: 'evaluated', outcome: passed ? 'pass' : 'fail',
          score: passed ? 1 : 0, summary: 'Benchmark Mock', primaryMetric: { key: metricKey, value: passed },
          nativeMetrics: { synthetic: true }, execution: { runId, submissionSource: 'mock', traceId: null },
          submissions: [submission.artifact], evaluation: { evaluationId, status: 'completed' }, evidenceArtifacts: [evidence.artifact], failure: null,
        },
      };
    });
    record.run = run;
    return run;
  }

  function reportRows(record: ExperimentRecord): BenchmarkCaseResult[] {
    const view = experimentView(record);
    const status = view.state;
    if (callbacks && record.run) {
      return record.run.cases.map(({ result }) => status === 'cancelled' && !benchmarkCaseSettled(result)
        ? { ...result, runStatus: 'cancelled' } : result);
    }
    if (status === 'completed') return record.run!.cases.map(item => item.result);
    return record.experiment.plan.caseIds.map((caseId, index) => ({
      caseId, externalCaseId: cases.find(item => item.id === caseId)!.externalCaseId,
      runStatus: status === 'cancelled' ? 'cancelled' : status === 'running' ? 'running_agent' : 'pending',
      outcome: null, score: null, summary: null, primaryMetric: null, nativeMetrics: null,
      execution: { runId: record.run?.cases[index].result.execution.runId ?? view.id + '-' + caseId, submissionSource: null, traceId: null },
      submissions: [], evaluation: null, evidenceArtifacts: [], failure: null,
    }));
  }

  async function overview(context: WorkspaceContext, id: string): Promise<BenchmarkExperimentOverview> {
    const record = findRecord(context, id);
    const experiment = experimentView(record);
    const state = record.run ? runState(record.run) : undefined;
    const reports = reportRows(record);
    const evaluated = reports.filter(row => row.score !== null);
    return structuredClone({
      experiment,
      ...(record.run && state && { job: {
        id: record.run.id, state, totalCases: reports.length, completedCases: reports.filter(benchmarkCaseSettled).length,
      } }),
      results: evaluated.flatMap(row => (experiment.plan.additionalEvaluators ?? []).map(evaluator => ({
        caseId: row.caseId, evaluator, status: 'scored' as const, score: row.score!, minimum: 0, maximum: 1,
      }))),
    });
  }

  return {
    callbacks,
    async dataset(_context, revision) {
      if (revision !== undefined && revision !== pinnedDataset.revision) throw notFound();
      return structuredClone(dataset);
    },
    recognizesDataset: id => id === datasetId,
    recognizesExperiment: id => id.startsWith(experimentPrefix),
    async targets(_context, id, revision) {
      if (id !== datasetId || revision !== pinnedDataset.revision) throw notFound();
      return { benchmarkKey: official.adapterKey, items: [structuredClone(target)] };
    },
    async prepare(context, input) {
      let selection: BenchmarkSelection;
      if ('sourceExperimentId' in input) {
        if (!input.sourceExperimentId.startsWith(experimentPrefix)) return { state: 'skipped' };
        selection = findRecord(context, input.sourceExperimentId).experiment.plan;
      } else {
        if (input.datasetId !== datasetId || (input.datasetRevision && input.datasetRevision !== pinnedDataset.revision) ||
            (input.datasetDigest && input.datasetDigest !== pinnedDataset.digest)) throw changed();
        selection = input;
      }
      checkSelection(selection);
      const owner = scope(context);
      const task = once(preparationRequests, JSON.stringify([owner, input.requestId]), input, () => {
        const ref = { taskId: idPrefix + 'preparation-' + randomUUID(), contextDigest: selectionDigest(pinnedDataset, selection) };
        const created = { ref, createdAt: now() };
        preparations.set(ref.taskId, { owner, task: created });
        return created;
      });
      return preparationView(task);
    },
    async preparation(context, id) {
      return preparationView(findPreparation(context, id));
    },
    async create(context, draft, key) {
      validateOperationKey(key);
      const initial = once(createRequests, JSON.stringify([scope(context), key]), draft,
        () => createRecord(context, draft).experiment);
      return structuredClone(initial);
    },
    async listExperiments(context, ids, skill) {
      const owner = scope(context);
      return structuredClone([...experiments.values()].filter(item => item.owner === owner &&
        (!skill || (item.record.experiment.plan.agentSkill?.name === skill.name && item.record.experiment.plan.agentSkill.version === skill.version)) &&
        (!ids || ids.includes(item.record.experiment.id))).map(({ record }) => {
          const experiment = experimentView(record);
          const { plan } = experiment;
          const listSummary = summarizeExperimentList(experiment.state, plan.caseIds.length, reportRows(record).map(row =>
            row.score !== null ? { status: 'scored', score: row.score } : { status: 'unscored' }));
          return { ...experiment, listSummary: { ...listSummary, agentName: plan.agent } };
        }).reverse());
    },
    async start(context, id, key) {
      validateOperationKey(key);
      const record = findRecord(context, id);
      return once(startRequests, JSON.stringify([scope(context), id, key]), id, () => {
        if (record.run) {
          throw benchmarkError('BENCHMARK_RUN_EXISTS', 'conflict', 'The Benchmark experiment already has a run.');
        }
        requirePreparation(context, record.experiment.plan);
        return { id: createRun(context, record).id };
      });
    },
    overview,
    async cancel(context, id) {
      const record = findRecord(context, id);
      if (record.run && runState(record.run) !== 'completed') record.run.cancelled = true;
      return overview(context, id);
    },
    async copy(context, id, environment, key) {
      validateOperationKey(key);
      return once(copyRequests, JSON.stringify([scope(context), id, key]), environment, () => {
        const source = findRecord(context, id).experiment;
        const record = createRecord(context, { name: source.name, plan: { ...source.plan, environment } });
        return { id: record.experiment.id, runId: createRun(context, record).id };
      });
    },
    async report(context, id, filter: BenchmarkReportFilter): Promise<BenchmarkReport> {
      const record = findRecord(context, id);
      const rows = reportRows(record);
      const settled = rows.filter(benchmarkCaseSettled);
      const outcomes: Record<BenchmarkVerdict, number> = { pass: 0, warn: 0, fail: 0, unknown: 0 };
      for (const row of settled) outcomes[row.outcome ?? 'unknown']++;
      const shown = rows.filter(row => (!filter.status || row.runStatus === filter.status) &&
        (!filter.verdict || row.outcome === filter.verdict) && (!filter.caseId || row.caseId === filter.caseId));
      const pageSize = filter.pageSize ?? 20;
      const page = Math.min(filter.page ?? 1, Math.max(1, Math.ceil(shown.length / pageSize)));
      const completed = settled.length;
      const scored = settled.flatMap(item => item.score === null ? [] : [item.score]);
      const averageScore = scored.length ? scored.reduce((total, score) => total + score, 0) / scored.length : null;
      return structuredClone({
        experimentId: id, status: experimentView(record).state,
        benchmark: { key: official.adapterKey, displayName: official.displayName, evaluatorKey: official.evaluatorKey },
        progress: { total: rows.length, completed, pending: rows.length - completed, coverageRate: rows.length ? (completed / rows.length) * 100 : 0 },
        outcomes, metrics: {
          primary: completed ? { key: 'mock.passRate', value: (outcomes.pass / rows.length) * 100, numerator: outcomes.pass, denominator: rows.length } : null,
          averageScore: { value: averageScore, count: scored.length },
        },
        cases: shown.slice((page - 1) * pageSize, page * pageSize), pagination: { page, pageSize, total: shown.length },
      });
    },
    async artifact(context, id, evaluationId) {
      if (callbacks) return callbacks.readArtifact(scope(context), id, evaluationId);
      const asset = assets.get(id);
      if (!asset || asset.owner !== scope(context) || asset.evaluationId !== evaluationId ||
          experimentView(findRecord(context, asset.experimentId)).state !== 'completed') throw notFound();
      return { artifact: { ...asset.content.artifact }, bytes: Buffer.from(asset.content.bytes) };
    },
    async faultModes(_context, platform) {
      const supportedPlatforms = ['opencode'];
      return {
        registryVersion: 'benchmark-mock-v1',
        items: platform && !supportedPlatforms.includes(platform) ? [] : [{
          id: 'benchmark-mock-delay', name: 'Simulated delay', description: 'Synthetic reliability fixture.',
          supportedPlatforms, parameters: [{ key: 'delayMs', label: 'Delay (ms)', type: 'integer', min: 0, max: 1000, unit: 'ms' }], submodes: [],
        }],
      };
    },
    async generateSkillSamples(context, name, input): Promise<SkillBenchmarkSamples> {
      const key = JSON.stringify([scope(context), name, input.version]);
      const previous = generatedSkills.get(key) ?? { routing: [], outcome: false };
      const queries = Array.from({ length: input.includeRouting ? input.routingCount : 0 }, (_, i) => 'Benchmark Mock routing sample ' + (i + 1));
      const created = queries.filter(query => !previous.routing.includes(query));
      const outcome = input.includeOutcome && !previous.outcome;
      const routing = [...previous.routing, ...created];
      generatedSkills.set(key, { routing, outcome: previous.outcome || outcome });
      const skillId = idPrefix + 'skill-' + sha256(key).slice(7, 27);
      return {
        skill: { id: skillId, name, version: input.version }, generator_skills: ['benchmark-mock'],
        created: {
          routing: created.map(query => ({ id: skillId + '-routing-' + (routing.indexOf(query) + 1), query })),
          outcome: outcome ? [{ id: skillId + '-outcome', query: 'Benchmark Mock outcome sample' }] : [],
        },
        skipped: { routingDuplicates: queries.filter(query => previous.routing.includes(query)),
          outcomeAlreadyExists: input.includeOutcome && previous.outcome },
        inventory: { routingCount: routing.length, outcomeCount: previous.outcome || outcome ? 1 : 0 },
      };
    },
  };
}
