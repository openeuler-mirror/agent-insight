import { selectExperimentCasePage } from '../application/experiment-case-page';
import { createHash, randomUUID } from 'node:crypto';
import type { ObservationTraceDetail, ObservationTraceSummary } from '../../observation/interfaces/trace-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import { traceValues } from '../application/evaluation-requests';
import { invalidWorkbench, workbenchError } from '../validation/workbench-evaluation-input';
import type { AppendExperimentCase } from '../interfaces/experiment-management-service';
import type { DatasetCase, DatasetVersion } from '../interfaces/dataset-service';
import type { CaseResult, ExperimentPlan, ExperimentReport, ExperimentState } from '../interfaces/experiment-service';
import type {
  WorkbenchAsset, WorkbenchCreatedExperiment, WorkbenchDataset, WorkbenchService,
  WorkbenchExecutionDetails, WorkbenchExperiment, WorkbenchExperimentDraft, WorkbenchPreset,
  WorkbenchStaticOverview, WorkbenchStaticRun, WorkbenchTask, WorkbenchStaticIssue,
} from '../interfaces/workbench-evaluation-service';

export const workbenchMockSkillName = 'workbench-mock-example';
export const workbenchMockIds = {
  dataset: 'workbench-mock-dataset-',
  experiment: 'workbench-mock-experiment-',
  execution: 'workbench-mock-execution-',
  watchTrace: Buffer.from('watchmoc').toString('hex'),
} as const;

interface StaticRecord {
  readonly asset: WorkbenchAsset;
  readonly id: string;
  readonly taskId: string;
  readonly startedAt: number;
  readonly readyAt: number;
  readonly contentHash: string;
}
interface ExperimentRecord {
  readonly asset: WorkbenchAsset;
  experiment: WorkbenchExperiment;
  readonly draft: WorkbenchExperimentDraft;
  readonly caseIds: string[];
  readonly inputs: DatasetCase[];
  plan: ExperimentPlan & { dataset: NonNullable<ExperimentPlan['dataset']> };
  watch?: { enabled: boolean; nextTraceAt?: number; captured: boolean };
  readonly finishedCases: Map<string, Partial<Record<'a' | 'b', number>>>;
  readonly resultRetries: Map<string, { readonly readyAt: number }>;
  readonly caseOutputs: Map<string, string>;
  readonly autoEval?: boolean;
  readonly gradedCases: Set<string>;
  description?: string;
  executionName?: string;
  run?: { id: string; readyAt: number; cancelled: boolean; caseIds: readonly string[]; index: number; side?: 'a' | 'b'; evaluate: boolean };
}
interface WorkbenchState {
  datasets: Map<string, DatasetVersion & { eligiblePresets: readonly WorkbenchPreset[] }>;
  staticEvaluations: Map<string, StaticRecord>;
  experiments: Map<string, ExperimentRecord>;
  watchTraces: Map<string, ObservationTraceDetail>;
  cancellations: Map<string, { id: string; requestedAt: number; readyAt: number }>;
  operations: Map<string, { input: string; result: unknown }>;
}

const versions = [1, 2];
const presets: readonly WorkbenchPreset[] = ['use-case', 'trigger', 'skill-ab'];
const evaluator = { key: 'workbench-mock-evaluator', version: '1', eligiblePresets: presets };
const target = {
  key: 'workbench-mock-agent', version: '1', platform: 'mock', supportsSkillSnapshot: true,
  supportsTriggerRouting: true, models: ['workbench-mock-model'],
};

const timestamp = (ms: number) => new Date(ms).toISOString();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const staticKey = (asset: WorkbenchAsset) => JSON.stringify([asset.name, asset.version]);
const skillFiles = (version: number) => ({
  'SKILL.md': '---\nname: ' + workbenchMockSkillName + '\ndescription: Deterministic workbench sample.\n---\n\n# Workbench sample v' + version + '\n\nReturn the matching order status.',
});
export const workbenchMockSkillVersions = { name: workbenchMockSkillName, versions: versions.map(skillFiles) };
const notFound = (message: string) => workbenchError('WORKBENCH_RESOURCE_NOT_FOUND', message, 'not-found');
const conflict = (message: string) => workbenchError('WORKBENCH_CONFLICT', message, 'conflict');

function canonicalJson(input: unknown): string {
  return JSON.stringify(input, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
  });
}

function runOnce<T>(workspace: WorkbenchState, scope: string, key: string, input: unknown, operation: () => T) {
  if (!/^[!-~]{1,256}$/.test(key) || key.includes(',')) throw invalidWorkbench();
  const id = JSON.stringify([scope, key]);
  const fingerprint = canonicalJson(input);
  const previous = workspace.operations.get(id);
  if (previous) {
    if (previous.input !== fingerprint) throw conflict('This idempotency key has already been used for a different request.');
    return { result: structuredClone(previous.result) as T, reused: true };
  }
  const result = operation();
  workspace.operations.set(id, { input: fingerprint, result: structuredClone(result) });
  return { result, reused: false };
}

function sampleCase(id: string, input: string, expectedOutput: string, shouldTrigger?: boolean): DatasetCase {
  return { id, input, expectedOutput, evaluationFocus: '', tags: [], trajectory: '',
    values: shouldTrigger === undefined ? {} : { should_trigger: shouldTrigger } };
}

function sampleDataset(id: string, time: number, trigger: boolean) {
  const cases = trigger ? [
    sampleCase('order-match', 'Track order MO-100', 'Delivered', true),
    sampleCase('unrelated', 'Summarize the weather report', '', false),
  ] : [sampleCase('order-match', 'What is the status of order MO-100?', 'Delivered')];
  return {
    id, revision: '1', digest: digest(JSON.stringify(cases)),
    name: trigger ? 'Mock trigger dataset' : 'Mock order status cases',
    description: 'Deterministic workbench fixture', targetAgent: '', targetSkill: workbenchMockSkillName, tags: ['mock'],
    datasetKind: 'ideal_output' as const,
    fields: trigger ? [{ key: 'should_trigger', label: 'should_trigger', type: 'boolean' as const }] : [],
    cases, caseCount: cases.length, createdAt: timestamp(time), updatedAt: timestamp(time),
    eligiblePresets: (trigger ? ['trigger'] : ['use-case', 'skill-ab']) as readonly WorkbenchPreset[],
  };
}

function summarizeDataset(dataset: ReturnType<typeof sampleDataset> | (DatasetVersion & { eligiblePresets: readonly WorkbenchPreset[] })): WorkbenchDataset {
  const { id, revision, digest, name, caseCount, eligiblePresets } = dataset;
  return { id, revision, digest, name, caseCount, eligiblePresets, datasetKind: 'ideal_output' };
}

export function createWorkbenchEvaluationMock(options: {
  now?: () => number;
  delayMs?: number;
  readTrace?: (context: CallContext, id: string) => Promise<ObservationTraceDetail>;
  listTraces?: (context: CallContext) => Promise<readonly ObservationTraceSummary[]>;
  readDataset?: (context: CallContext, id: string, revision: string) => Promise<DatasetVersion>;
  readSkillVersion?: (context: CallContext, name: string, version: number) => Promise<{ content: string }>;
  readCatalogVersion?: WorkbenchService['getSkillVersion'];
} = {}): WorkbenchService {
  const states = new Map<string, WorkbenchState>();
  const now = options.now ?? Date.now;
  const delay = options.delayMs ?? 900;
  if (!Number.isSafeInteger(delay) || delay < 0) throw new RangeError('Invalid workbench mock delay');

  function workspace(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    const existing = states.get(key);
    if (existing) return existing;
    const dataset = sampleDataset(workbenchMockIds.dataset + 'example', now(), false);
    const state: WorkbenchState = {
      datasets: new Map([[dataset.id, dataset]]), staticEvaluations: new Map(),
      experiments: new Map(), watchTraces: new Map(), operations: new Map(), cancellations: new Map(),
    };
    states.set(key, state);
    return state;
  }

  function assertSkill(name: string, version?: number) {
    if (name !== workbenchMockSkillName || version !== undefined && !versions.includes(version)) throw notFound('Mock Skill version not found.');
  }

  function assertAsset(asset: WorkbenchAsset) {
    if (asset.sessionId) throw notFound('Mock Skill version not found.');
    assertSkill(asset.name, asset.version);
  }

  function staticTask(record: StaticRecord, time: number): WorkbenchTask {
    const completed = record.readyAt <= time;
    return {
      id: record.taskId, type: 'static-evaluation', status: completed ? 'completed' : 'running',
      skillName: record.asset.name, version: record.asset.version,
      resultId: completed ? record.id : undefined, createdAt: timestamp(record.startedAt),
      updatedAt: timestamp(completed ? record.readyAt : record.startedAt),
    };
  }

  function contentHash(asset: WorkbenchAsset) {
    const files = skillFiles(asset.version);
    return digest(canonicalJson(files));
  }

  function qualityIssue(record: StaticRecord): WorkbenchStaticIssue {
    return { id: record.id + ':fallback', severity: 'high', summary: 'Unspecified fallback when the order cannot be found',
      dimension: 'completeness', evidence: 'The baseline only describes the matching-order scenario.',
      suggestedFix: 'Describe the missing-order fallback explicitly.' };
  }

  function staticOverview(asset: WorkbenchAsset, record?: StaticRecord): WorkbenchStaticOverview {
    const completed = record && record.readyAt <= now();
    const currentHash = contentHash(asset);
    const stale = record && record.contentHash !== currentHash;
    const blocked = completed && !stale && asset.name === workbenchMockSkillName && asset.version === 2;
    return {
      skillName: asset.name, version: asset.version, contentHash: currentHash,
      gate: { state: stale ? 'stale' : blocked ? 'blocked' : completed ? 'passed' : record ? 'running' : 'not_started',
        highIssueCount: blocked ? 1 : 0, message: '' },
      evaluation: completed ? {
        id: record.id, status: 'completed', ranAt: timestamp(record.readyAt), durationMs: delay,
        scores: { scores: { clarity: 90, completeness: blocked ? 54 : 86 } }, issues: blocked ? [qualityIssue(record)] : [],
      } : null,
    };
  }

  function datasetVersion(state: WorkbenchState, id: string, revision?: string) {
    const dataset = state.datasets.get(id);
    if (!dataset || revision !== undefined && revision !== dataset.revision) throw notFound('Mock dataset version not found.');
    return dataset;
  }

  function experimentView(record: ExperimentRecord, time: number): WorkbenchExperiment {
    const run = record.run;
    let status: ExperimentState = 'draft';
    if (run) status = run.cancelled ? 'cancelled' : run.readyAt <= time ? 'completed' : 'running';
    return { ...record.experiment, status, caseCount: record.caseIds.length };
  }

  function clearFinishedCancellations(state: WorkbenchState) {
    for (const [id, cancellation] of state.cancellations) {
      if (cancellation.readyAt > now()) continue;
      state.experiments.delete(id);
      state.cancellations.delete(id);
    }
  }

  function findExperiment(state: WorkbenchState, id: string) {
    clearFinishedCancellations(state);
    const item = state.experiments.get(id);
    if (!item) throw notFound('Mock experiment not found.');
    return item;
  }

  function findExecution(state: WorkbenchState, id: string) {
    const item = [...state.experiments.values()].find(record => record.experiment.grayscaleTaskId === id);
    if (!item) throw notFound('Mock execution task not found.');
    return item;
  }

  function createRecord(state: WorkbenchState, asset: WorkbenchAsset, draft: WorkbenchExperimentDraft): ExperimentRecord {
    assertAsset(asset);
    if ('executionTarget' in draft) {
      if (draft.executionTarget !== target.key || draft.model && !target.models.includes(draft.model)) throw invalidWorkbench();
      if (draft.preset === 'trigger' && !draft.model) throw invalidWorkbench();
    }
    if (draft.preset === 'skill-ab') {
      const enableA = draft.versionAEnabled !== false;
      const enableB = draft.versionBEnabled !== false;
      if (!enableA && !enableB || enableB && (draft.compareVersion === undefined ||
          !versions.includes(draft.compareVersion) || enableA && draft.compareVersion === asset.version)) throw invalidWorkbench();
    }
    if (draft.evaluators?.some(ref => ref.key !== evaluator.key || ref.version !== evaluator.version)) throw invalidWorkbench();

    const draftDataset = 'dataset' in draft ? draft.dataset : undefined;
    const storedDataset = draftDataset && datasetVersion(state, draftDataset.id, draftDataset.revision);
    if (storedDataset && (storedDataset.digest !== draftDataset?.digest || !storedDataset.eligiblePresets.includes(draft.preset))) {
      throw conflict('The dataset snapshot does not match the selected experiment.');
    }
    const ids = draft.traceSource === 'generate' ? draft.caseIds :
      draft.preset === 'skill-ab' ? draft.traces.map(item => item.traceId) : draft.evidence.map(item => item.caseId);
    const inputs = ids.map(id => {
      if (!storedDataset) return sampleCase(id, id, '');
      const item = storedDataset.cases.find(entry => entry.id === id);
      if (!item) throw invalidWorkbench();
      return item;
    });
    if (draft.traceSource === 'existing' && draft.preset === 'use-case' && draft.caseIds &&
        (ids.length !== draft.caseIds.length || draft.caseIds.some(id => !ids.includes(id)))) throw invalidWorkbench();
    if (draft.preset === 'trigger' &&
        (!inputs.some(item => item.values.should_trigger === true) || !inputs.some(item => item.values.should_trigger === false))) {
      throw invalidWorkbench();
    }

    const id = workbenchMockIds.experiment + randomUUID();
    const data = draftDataset ?? { id: workbenchMockIds.dataset + id, revision: '1', digest: digest(JSON.stringify(inputs)) };
    if (!draftDataset) {
      const sample = sampleDataset(data.id, now(), false);
      state.datasets.set(data.id, {
        ...sample, ...data, name: 'Mock Trace cases', cases: inputs, caseCount: inputs.length,
      });
    }
    const evals = draft.evaluators ?? [{ key: evaluator.key, version: evaluator.version }];
    const plan: ExperimentRecord['plan'] = draft.traceSource === 'existing' && draft.preset === 'use-case'
      ? { mode: 'score_only', dataset: data, evaluators: evals, evidence: draft.evidence }
      : { mode: 'execute_then_score', dataset: data, evaluators: evals, executionTarget: draft.executionTarget };
    const grayscaleTaskId = 'executionTarget' in draft ? workbenchMockIds.execution + randomUUID() : undefined;
    const experiment: WorkbenchExperiment = {
      id, name: draft.name ?? ('Mock experiment · ' + draft.preset), preset: draft.preset,
      status: 'draft', traceSource: draft.traceSource, caseCount: ids.length, createdAt: timestamp(now()), grayscaleTaskId,
    };
    const watch = 'watchMode' in draft && draft.watchMode ? { enabled: true, captured: false } : undefined;
    const record: ExperimentRecord = { asset: structuredClone(asset), experiment, draft: structuredClone(draft), caseIds: [...ids],
      inputs, plan, finishedCases: new Map(), resultRetries: new Map(), caseOutputs: new Map(), gradedCases: new Set(), watch };
    state.experiments.set(id, record);
    return record;
  }

  function sideEnabled(record: ExperimentRecord, side: 'a' | 'b') {
    return side === 'a' ? record.draft.versionAEnabled !== false :
      record.draft.preset === 'skill-ab' && record.draft.versionBEnabled !== false;
  }

  function settle(state: WorkbenchState, record: ExperimentRecord) {
    const run = record.run;
    if (!run || experimentView(record, now()).status !== 'completed') return;
    for (const id of run.caseIds) {
      const pair = record.finishedCases.get(id) ?? {};
      for (const side of ['a', 'b'] as const) {
        if (sideEnabled(record, side) && (!run.side || run.side === side)) {
          pair[side] = run.index;
          const gradeKey = JSON.stringify([id, side]);
          if (run.evaluate) record.gradedCases.add(gradeKey);
          else record.gradedCases.delete(gradeKey);
        }
      }
      record.finishedCases.set(id, pair);
    }
    const watch = record.watch;
    if (watch?.enabled && !watch.captured && watch.nextTraceAt !== undefined && watch.nextTraceAt <= now()
        && record.plan.mode === 'score_only') {
      const id = record.experiment.id + '-observed';
      const traceId = workbenchMockIds.watchTrace + digest(id).slice(0, 16);
      const spanId = digest(traceId).slice(0, 16);
      const start = BigInt(watch.nextTraceAt) * 1_000_000n;
      const capturedAt = timestamp(watch.nextTraceAt);
      const revision = digest(traceId + capturedAt);
      const name = 'Mock matching order-status Trace';
      const summary = { id: traceId, traceId, revision, spanCount: 1, status: 'success' as const,
        timestamp: capturedAt, startedAt: capturedAt, name };
      const mockCase = sampleCase(id, name, 'Delivered');
      state.watchTraces.set(traceId, { ...summary, trace: summary, rootSpanId: spanId,
        interactions: { items: [{ id: spanId, name }] }, spans: [{ traceId, spanId, name,
          startTimeUnixNano: start.toString(), endTimeUnixNano: (start + 1_000_000n).toString(),
          attributes: { 'agent_insight.mock': true, 'output.value': mockCase.expectedOutput } }] });
      const cases = [...record.inputs, mockCase];
      const source = datasetVersion(state, record.plan.dataset.id, record.plan.dataset.revision);
      const dataset = { ...source, id: workbenchMockIds.dataset + id, revision: '1', digest: digest(canonicalJson(cases)),
        caseCount: cases.length, cases, updatedAt: timestamp(watch.nextTraceAt) };
      state.datasets.set(dataset.id, dataset);
      record.plan = { ...record.plan, dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
        evidence: [...record.plan.evidence, { caseId: id, traceId, revision, spanId }] };
      record.caseIds.push(id);
      record.inputs.push(mockCase);
      record.finishedCases.set(id, { a: run.index });
      watch.captured = true;
    }
  }

  function resultRows(state: WorkbenchState, record: ExperimentRecord): (CaseResult & { id: string })[] {
    settle(state, record);
    return [...record.finishedCases.keys()].filter(caseId => record.autoEval === undefined ||
      record.gradedCases.has(JSON.stringify([caseId, 'a'])) || record.gradedCases.has(JSON.stringify([caseId, 'b'])))
      .flatMap(caseId => record.plan.evaluators.map((ref, index) => {
      const id = record.experiment.id + ':' + caseId + ':' + ref.key;
      const traceId = record.plan.mode === 'score_only' ? record.plan.evidence.find(item => item.caseId === caseId)?.traceId : undefined;
      const retry = record.resultRetries.get(id);
      return retry && retry.readyAt > now() ? { id, caseId, evaluator: ref, traceId, status: 'unscored', reason: 'RESULT_REEVALUATING' }
        : { id, caseId, evaluator: ref, traceId, status: 'scored', score: 0.82 + (index % 3) * 0.03, minimum: 0, maximum: 1 };
    }));
  }

  function report(state: WorkbenchState, record: ExperimentRecord): ExperimentReport {
    const results = resultRows(state, record);
    const row = experimentView(record, now());
    const experiment = { id: row.id, name: row.name, createdAt: row.createdAt, plan: record.plan, state: row.status };
    if (!record.run || row.status === 'draft') return { experiment, results };
    return {
      experiment, results, job: { id: record.run.id, state: row.status,
        completedCases: record.finishedCases.size, totalCases: record.caseIds.length },
    };
  }

  function appendSelections(state: WorkbenchState, record: ExperimentRecord,
    selections: readonly (AppendExperimentCase & { actualOutput?: string })[]) {
    if (record.plan.mode !== 'score_only') throw conflict('Only experiments with existing Trace can append cases.');
    if (experimentView(record, now()).status === 'running') throw conflict('The mock experiment is already running.');
    const plan = record.plan;
    const source = datasetVersion(state, plan.dataset.id, plan.dataset.revision);
    const identities = new Set(plan.evidence.map(row => JSON.stringify([row.traceId, row.revision, row.spanId])));
    const added: { input: DatasetCase; evidence: AppendExperimentCase; actualOutput?: string }[] = [];
    let reused = 0;
    for (const selection of selections) {
      const original = source.cases.find(item => item.id === selection.caseId);
      if (!original) throw notFound('Mock dataset case not found.');
      const identity = JSON.stringify([selection.traceId, selection.revision, selection.spanId]);
      if (identities.has(identity)) { reused++; continue; }
      identities.add(identity);
      const id = 'appended-' + digest(JSON.stringify([record.experiment.id, original.id, identity])).slice(0, 24);
      added.push({ input: { ...original, id, expectedOutput: selection.referenceOutput ?? original.expectedOutput },
        evidence: { caseId: id, traceId: selection.traceId, revision: selection.revision, spanId: selection.spanId },
        actualOutput: selection.actualOutput });
    }
    if (!added.length) return { added: 0, reused, evaluating: false };
    const inputs = [...record.inputs, ...added.map(item => item.input)];
    const id = workbenchMockIds.dataset + randomUUID();
    const dataset = { ...source, id, revision: '1', digest: digest(canonicalJson(inputs)), caseCount: inputs.length,
      cases: inputs, updatedAt: timestamp(now()) };
    state.datasets.set(id, dataset);
    record.plan = { ...plan, dataset: { id, revision: dataset.revision, digest: dataset.digest },
      evidence: [...plan.evidence, ...added.map(item => item.evidence)] };
    const addedIds = added.map(item => item.input.id);
    record.inputs.push(...added.map(item => item.input));
    record.caseIds.push(...addedIds);
    for (const item of added) if (item.actualOutput !== undefined) record.caseOutputs.set(item.input.id, item.actualOutput);
    if (record.run) start(state, record, addedIds, true);
    return { added: added.length, reused, evaluating: Boolean(record.run) };
  }

  function outputOf(span: ObservationTraceDetail['spans'][number]) {
    return span.attributes.output ?? span.attributes['output.value'] ??
      ((span.attributes.role === 'assistant' || span.attributes.role === 'tool') ? span.attributes.content : undefined);
  }

  function textOutput(output: ReturnType<typeof outputOf>) {
    return typeof output === 'string' ? output : output == null ? undefined : JSON.stringify(output);
  }

  function reusableDraft(record: ExperimentRecord): WorkbenchExperimentDraft {
    const draft = record.draft;
    return draft.preset === 'use-case' && draft.traceSource === 'existing'
      ? { ...draft, watchMode: record.watch?.enabled === true } : draft;
  }

  function start(state: WorkbenchState, record: ExperimentRecord, caseIds: readonly string[], rerun = false, side?: 'a' | 'b', evaluate = true) {
    if (caseIds.some(id => !record.caseIds.includes(id))) throw invalidWorkbench();
    if (record.run && !rerun) return record.run.id;
    if (experimentView(record, now()).status === 'running') throw conflict('The mock experiment is already running.');
    const id = randomUUID();
    settle(state, record);
    const index = (record.run?.index ?? 0) + 1;
    record.run = { id, readyAt: now() + delay, cancelled: false, caseIds: [...caseIds], index, side, evaluate };
    if (record.watch?.enabled && record.watch.nextTraceAt === undefined) {
      record.watch.nextTraceAt = record.run.readyAt + Math.max(delay, 3_000);
    }
    return id;
  }

  function executionView(state: WorkbenchState, record: ExperimentRecord, id: string): WorkbenchExecutionDetails {
    const row = experimentView(record, now());
    settle(state, record);
    const outputs = Object.fromEntries(record.inputs.map(item => {
      const result = (side: 'a' | 'b') => {
        if (!sideEnabled(record, side)) return undefined;
        const selected = record.run?.caseIds.includes(item.id) && (!record.run.side || record.run.side === side);
        const completedIndex = record.finishedCases.get(item.id)?.[side];
        if (selected && row.status === 'running') return { status: 'running' as const };
        if (completedIndex === undefined) return { status: 'pending' as const };
        const output = record.caseOutputs.get(item.id) ?? (item.expectedOutput || 'Mock output');
        if (record.autoEval !== undefined && !record.gradedCases.has(JSON.stringify([item.id, side]))) {
          return { status: 'executed' as const, runIndex: completedIndex, output };
        }
        return { status: 'pass' as const, score: side === 'a' ? 82 : 89, runIndex: completedIndex, output };
      };
      return [item.id, { a: result('a'), b: result('b') }];
    }));
    return {
      id, kind: 'grayscale', taskName: record.executionName ?? row.name, skillName: record.asset.name,
      skillVersion: record.asset.version, createdAt: row.createdAt,
      activeRun: record.run && row.status === 'running' ? { runId: record.run.id, status: 'running' } : null,
      configJson: {
        taskDescription: record.description, sourceMode: record.draft.traceSource === 'generate' ? 'dataset' : 'trace',
        inputs: record.inputs.map(item => ({ id: item.id, label: item.input })),
      }, caseStatesJson: outputs,
    };
  }

  return {
    async findWatchTrace(context, traceId) {
      return workspace(context).watchTraces.get(traceId);
    },
    async renameExperiment(context, experimentId, name) {
      const record = findExperiment(workspace(context), experimentId);
      record.experiment = { ...record.experiment, name };
      return { name };
    },
    async stopWatch(context, experimentId) {
      const state = workspace(context);
      const record = findExperiment(state, experimentId);
      settle(state, record);
      if (record.watch) record.watch.enabled = false;
      return { watchMode: false };
    },
    async getStaticEvaluation(context, asset) {
      const state = workspace(context);
      assertAsset(asset);
      return staticOverview(asset, state.staticEvaluations.get(staticKey(asset)));
    },
    async runStaticEvaluation(context, asset, force, key) {
      const state = workspace(context);
      assertAsset(asset);
      const storageKey = staticKey(asset);
      let reusedRecord = false;
      const { result: record, reused } = runOnce(state, 'static:' + storageKey, key, force, () => {
        const previous = state.staticEvaluations.get(storageKey);
        if (previous && (!force || previous.readyAt > now())) {
          reusedRecord = true;
          return previous;
        }
        const time = now();
        const created = { id: randomUUID(), taskId: randomUUID(), startedAt: time, readyAt: time + delay, asset: structuredClone(asset),
          contentHash: contentHash(asset) };
        state.staticEvaluations.set(storageKey, created);
        return created;
      });
      const overview = staticOverview(asset, record);
      return { kind: record.readyAt > now() ? 'running' : 'done', overview, task: staticTask(record, now()), reused: reused || reusedRecord } satisfies WorkbenchStaticRun;
    },
    async listExperiments(context, asset, reuseFromId) {
      const state = workspace(context);
      assertAsset(asset);
      clearFinishedCancellations(state);
      const relevant = [...state.experiments.values()].filter(record =>
        record.asset.name === asset.name && record.asset.version === asset.version);
      const reused = reuseFromId ? relevant.find(item => item.experiment.id === reuseFromId) : undefined;
      if (reuseFromId && !reused) throw notFound('Reusable workbench experiment not found.');
      for (const item of relevant) settle(state, item);
      return structuredClone({
        experiments: relevant.reverse().map(item => experimentView(item, now())),
        reusableDraft: reused && reusableDraft(reused), datasets: [...state.datasets.values()].map(summarizeDataset),
        versions, evaluators: [evaluator], executionTargets: [target],
      });
    },
    async createExperiment(context, asset, draft, key) {
      const state = workspace(context);
      const { result: id } = runOnce(state, 'create-experiment:' + asset.name, key, { asset, draft },
        () => createRecord(state, asset, draft).experiment.id);
      const record = findExperiment(state, id);
      return structuredClone({
        experiment: experimentView(record, now()), grayscaleTaskId: record.experiment.grayscaleTaskId, selectedCaseIds: record.caseIds,
      }) satisfies WorkbenchCreatedExperiment;
    },
    async generateTriggerDataset(context, skillName, modelConfigId, key, datasetName, skillVersion) {
      assertSkill(skillName, skillVersion);
      const state = workspace(context);
      return runOnce(state, 'trigger-dataset:' + skillName, key, { modelConfigId, datasetName, skillVersion }, () => {
        const dataset = sampleDataset(workbenchMockIds.dataset + randomUUID(), now(), true);
        if (datasetName) dataset.name = datasetName;
        if (skillVersion) dataset.tags = ['skill-trigger', 'skill-version:' + skillVersion];
        state.datasets.set(dataset.id, dataset);
        return summarizeDataset(dataset);
      }).result;
    },
    async getDataset(context, id, revision) {
      const { eligiblePresets, ...dataset } = datasetVersion(workspace(context), id, revision);
      return structuredClone(dataset);
    },
    async getSkillVersion(context, name, version, includeFiles) {
      if (options.readCatalogVersion) {
        const catalog = await options.readCatalogVersion(context, name, version, includeFiles);
        return { ...catalog, skill: { ...catalog.skill, name, version } };
      }
      assertSkill(name, version);
      const files = skillFiles(version);
      const content = files['SKILL.md'];
      return {
        skill: { id: name, name, version, revision: String(version), digest: digest(content) },
        content, files: Object.keys(files), ...(includeFiles ? { version, activeVersion: versions[0], fileContents: files } : {}),
      };
    },
    async reportExperiment(context, id) {
      const state = workspace(context);
      return structuredClone(report(state, findExperiment(state, id)));
    },
    async experimentCases(context, id, caseId, page) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      const view = report(state, record);
      const matching = record.inputs.filter(item => !caseId || caseId === item.id);
      const { rows: inputs, pagination } = selectExperimentCasePage(matching, caseId ? undefined : page);
      const ids = new Set(inputs.map(item => item.id));
      return {
        id, name: record.experiment.name, watchMode: record.watch?.enabled === true, ...pagination,
        cases: inputs.map(item => {
          const current = record.run?.caseIds.includes(item.id) && view.job?.state;
          const state = current === 'running' ? 'running' : record.finishedCases.has(item.id) ? 'completed' :
            current === 'cancelled' ? 'cancelled' : 'queued';
          return { id: item.id, input: item.input, expectedOutput: item.expectedOutput,
            actualOutput: state === 'completed' ? record.caseOutputs.get(item.id) ?? (item.expectedOutput || 'Mock output') : undefined,
            traceId: view.results.find(result => result.caseId === item.id)?.traceId, state };
        }),
        results: resultRows(state, record).filter(item => ids.has(item.caseId))
          .map(item => ({ ...item, humanScore: null, humanReason: null, humanBy: null, humanAt: null })),
      };
    },
    async appendCases(context, id, input, key) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      if (record.plan.mode !== 'score_only') throw conflict('Only experiments with existing Trace can append cases.');
      const selections: (AppendExperimentCase & { actualOutput?: string })[] = [];
      for (const selection of input) {
        const prior = record.plan.evidence.some(row => row.traceId === selection.traceId &&
          row.revision === selection.revision && row.spanId === selection.spanId);
        if (prior) {
          selections.push(selection);
          continue;
        }
        const trace = state.watchTraces.get(selection.traceId) ?? await options.readTrace?.(context, selection.traceId);
        const span = trace?.spans.find(item => item.spanId === selection.spanId);
        const actualOutput = span ? textOutput(outputOf(span)) : undefined;
        if (!trace || trace.revision !== selection.revision || actualOutput === undefined) {
          throw workbenchError('WORKBENCH_TRACE_SELECTION_INVALID', 'The selected Trace revision and span must contain an output.');
        }
        selections.push({ ...selection, actualOutput });
      }
      return runOnce(state, 'append:' + id, key, input, () => appendSelections(state, record, selections)).result;
    },
    async rescan(context, id, key) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      if (record.plan.mode !== 'score_only') throw conflict('Only experiments with existing Trace can rescan.');
      const source = datasetVersion(state, record.plan.dataset.id, record.plan.dataset.revision);
      const caseByInput = new Map(source.cases.map(row => [row.input, row.id]));
      const candidates: (AppendExperimentCase & { actualOutput?: string })[] = record.plan.evidence.filter(selection =>
        state.watchTraces.get(selection.traceId)?.revision === selection.revision);
      if (options.listTraces && options.readTrace) {
        for (const summary of await options.listTraces(context)) {
          const trace = await options.readTrace(context, summary.traceId);
          const { input } = traceValues(trace);
          const caseId = typeof input === 'string' ? caseByInput.get(input) : undefined;
          const span = [...trace.spans].reverse().find(item => textOutput(outputOf(item)) !== undefined);
          if (caseId && span) candidates.push({ caseId, traceId: trace.traceId, revision: trace.revision, spanId: span.spanId,
            actualOutput: textOutput(outputOf(span)) });
        }
      }
      const result = runOnce(state, 'rescan:' + id, key, null, () => appendSelections(state, record, candidates)).result;
      return { added: result.added, reused: result.reused };
    },
    async retryResult(context, id, resultId, key) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      return runOnce(state, 'retry-result:' + id, key, resultId, () => {
        const result = resultRows(state, record).find(item => item.id === resultId);
        if (!result) throw notFound('Mock result not found.');
        if (result.status !== 'scored') throw conflict('The selected result is already being evaluated.');
        record.resultRetries.set(resultId, { readyAt: now() + delay });
        return { id: resultId, state: 'queued' as const };
      }).result;
    },
    async deleteExperiment(context, id) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      if (state.cancellations.has(id)) return { deleted: true, cancellationPending: true };
      if (record.run && experimentView(record, now()).status === 'running') {
        record.run.cancelled = true;
        state.cancellations.set(id, { id: randomUUID(), requestedAt: now(), readyAt: now() + delay });
        return { deleted: true, cancellationPending: true };
      }
      state.experiments.delete(id);
      return { deleted: true, cancellationPending: false };
    },
    async listPendingCancellations(context, { limit, cursor }) {
      const state = workspace(context);
      clearFinishedCancellations(state);
      const all = [...state.cancellations].map(([experimentId, row]) => ({ id: row.id, experimentId,
        updatedAt: timestamp(row.requestedAt), state: 'pending' as const })).sort((a, b) => a.id.localeCompare(b.id))
        .filter(row => !cursor || row.id > cursor);
      const items = all.slice(0, limit);
      return { items, ...(all.length > limit && { nextCursor: items.at(-1)?.id }) };
    },
    async startExperiment(context, id, key) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      return runOnce(state, 'start:' + id, key, null, () => ({ id: start(state, record, record.caseIds) })).result;
    },
    async cancelExperiment(context, id) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      if (record.run && experimentView(record, now()).status === 'running') record.run.cancelled = true;
      return structuredClone(report(state, record));
    },
    async copyExperiment(context, id, key) {
      const state = workspace(context);
      const record = findExperiment(state, id);
      return runOnce(state, 'copy:' + id, key, null, () => {
        const copy = createRecord(state, record.asset, reusableDraft(record));
        return { id: copy.experiment.id, runId: start(state, copy, copy.caseIds) };
      }).result;
    },
    async createGrayscaleTask(context, draft, key) {
      const state = workspace(context);
      const version = draft.versionA ?? draft.versionB;
      if (draft.versionA === draft.versionB) throw invalidWorkbench();
      for (const selected of new Set([version, draft.versionB])) {
        if (draft.skillName === workbenchMockSkillName) assertSkill(draft.skillName, selected);
        else if (options.readSkillVersion) await options.readSkillVersion(context, draft.skillName, selected);
        else throw notFound('Mock Skill version not found.');
      }
      let inputs: DatasetCase[];
      const caseOutputs = new Map<string, string>();
      const source = draft.source;
      if (source.kind === 'dataset') {
        const stored = state.datasets.get(source.dataset.id) ?? await options.readDataset?.(context, source.dataset.id, source.dataset.revision);
        if (!stored || stored.revision !== source.dataset.revision || stored.digest !== source.dataset.digest) {
          throw conflict('The dataset snapshot does not match the selected task.');
        }
        inputs = structuredClone(stored.cases);
      } else {
        inputs = [];
        for (const selection of source.traces) {
          const trace = state.watchTraces.get(selection.traceId) ?? await options.readTrace?.(context, selection.traceId);
          if (!trace || trace.revision !== selection.revision) throw conflict('The selected Trace revision is not available.');
          const { input, output } = traceValues(trace);
          const actual = output == null ? '' : typeof output === 'string' ? output : JSON.stringify(output);
          caseOutputs.set(trace.traceId, actual);
          inputs.push(sampleCase(trace.traceId, typeof input === 'string' ? input : JSON.stringify(input), ''));
        }
      }
      if (!inputs.length) throw invalidWorkbench();
      return runOnce(state, 'create-grayscale', key, draft, () => {
        const id = workbenchMockIds.experiment + randomUUID();
        const executionId = workbenchMockIds.execution + randomUUID();
        const datasetId = workbenchMockIds.dataset + randomUUID();
        const base = sampleDataset(datasetId, now(), false);
        const dataset = { ...base, digest: digest(canonicalJson(inputs)), caseCount: inputs.length, cases: inputs };
        state.datasets.set(datasetId, dataset);
        const data = { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
        const caseIds = inputs.map(row => row.id);
        const executionTarget = source.kind === 'dataset' ? source.executionTarget : target.key;
        const common = { preset: 'skill-ab' as const, name: draft.taskName, compareVersion: draft.versionB,
          versionAEnabled: draft.versionA !== null, versionBEnabled: true, executionTarget };
        const selection: WorkbenchExperimentDraft = source.kind === 'dataset' ?
          { ...common, traceSource: 'generate', dataset: data, caseIds } :
          { ...common, traceSource: 'existing', traces: source.traces };
        const record: ExperimentRecord = {
          asset: { name: draft.skillName, version }, draft: selection, caseIds, inputs, caseOutputs, autoEval: draft.autoEval,
          experiment: { id, name: draft.taskName, preset: 'skill-ab', status: 'draft', traceSource: selection.traceSource,
            caseCount: caseIds.length, createdAt: timestamp(now()), grayscaleTaskId: executionId },
          plan: { mode: 'execute_then_score', dataset: data, evaluators: draft.evaluators, executionTarget },
          finishedCases: new Map(), resultRetries: new Map(), gradedCases: new Set(), description: draft.taskDescription,
        };
        state.experiments.set(id, record);
        return executionView(state, record, executionId);
      }).result;
    },
    async listGrayscaleTasks(context) {
      const state = workspace(context);
      clearFinishedCancellations(state);
      return [...state.experiments.values()].reverse().flatMap(record => {
        if (record.experiment.preset !== 'skill-ab' || !record.experiment.grayscaleTaskId) return [];
        const { caseStatesJson, ...summary } = executionView(state, record, record.experiment.grayscaleTaskId);
        return [summary];
      });
    },
    async executionDetails(context, id) {
      const state = workspace(context);
      return executionView(state, findExecution(state, id), id);
    },
    async execute(context, id, command, key) {
      const state = workspace(context);
      const record = findExecution(state, id);
      return runOnce(state, 'execute:' + id, key, command, () => {
        if (command.action === 'abort') {
          if (!record.run || experimentView(record, now()).status !== 'running') throw conflict('The mock execution task is not running.');
          record.run.cancelled = true;
          return { id: record.run.id, state: 'cancelled' as const };
        }
        if ('caseIds' in command) return { id: start(state, record, command.caseIds, true, undefined,
          command.action === 'evaluate' || record.autoEval !== false), state: 'running' as const };
        settle(state, record);
        const pair = record.finishedCases.get(command.caseId);
        if (!sideEnabled(record, command.side) || pair?.[command.side] !== command.runIndex) {
          throw conflict('The selected run is no longer current.');
        }
        return { id: start(state, record, [command.caseId], true, command.side,
          command.action === 'retry-run' || record.autoEval !== false), state: 'running' as const };
      }).result;
    },
    async updateExecution(context, id, name, description) {
      const state = workspace(context);
      const record = findExecution(state, id);
      record.executionName = name;
      record.description = description;
      return executionView(state, record, id);
    },
  };
}
