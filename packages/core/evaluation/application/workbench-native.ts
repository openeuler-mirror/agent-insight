import { traceSkillKey } from './trace-skill-reviews';
import { optimizationSource, workbenchResultId as resultId } from './optimization-source';
import { validateAgentVersion } from './agent-evaluation-versions';
import { summarizeExperimentList } from './experiment-list';
import { prepareGrading } from './sandbox-scoring';
import { selectExperimentCasePage } from './experiment-case-page';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isDeviceSkillExecution } from '../../foundation/device-protocol/evaluation-execution';
import type { AgentTaskRuntime } from '../../foundation/agent-runtime/interfaces/agent-runtime';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import type { DatasetService } from '../interfaces/dataset-service';
import type { BenchmarkService } from '../interfaces/benchmark-service';
import type { EvaluationAsset, EvaluatorDescriptor, EvaluatorRef, EvaluatorRegistry, EvaluatorResult } from '../interfaces/evaluation-service';
import type { AppendExperimentCase, ExperimentCaseQuery } from '../interfaces/experiment-management-service';
import { ordinaryExecutionLimits, type ExperimentReport, type ExperimentExecutor, type OrdinaryCaseExecution, type ExperimentState, type SkillExperimentComparison } from '../interfaces/experiment-service';
import type { WorkbenchAsset, WorkbenchCaseEvidenceReader, WorkbenchExperimentCases, WorkbenchComparisonService, WorkbenchCreatedExperiment, WorkbenchExperiment, WorkbenchExperimentDraft, WorkbenchService } from '../interfaces/workbench-evaluation-service';
import type { ExperimentEvidence, ExperimentServiceDependencies } from '../interfaces/internal/experiments';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';
import { runCasePool, trackOrdinaryCase } from './experiment-case-progress';
import { applyWorkbenchLinks, finishWorkbenchBatch } from './workbench-native-records';
import { dueTraceLinks, pendingTraceLink, resolveTraceLinks } from './experiment-trace-links';
import { evaluateExperimentCase, getExperimentEvaluators } from './experiments';
import { traceJobOutput } from './evaluation-jobs';
import { invalidWorkbench, workbenchCaseFieldLimit as fieldLimit, workbenchError, workbenchOperationKey } from '../validation/workbench-evaluation-input';
import type {
  NativeWorkbenchCase, NativeWorkbenchExperiment, WorkbenchCaseTemplate, WorkbenchOperation, WorkbenchRecords, WorkbenchTransactionalRecords,
} from '../interfaces/internal/workbench-native-records';
import type { ObservationReader, WorkbenchDeviceExecution } from '../interfaces/internal/workbench-native';

export const workbenchNativeIds = {
  experiment: 'wb-native-exp-',
  dataset: 'wb-native-dataset-', execution: 'wb-native-execution-', watchTrace: '',
} as const;

const now = () => new Date().toISOString();
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const op = (scope: string, key: string, input: unknown) => ({ key: hash([scope, workbenchOperationKey(key)]), digest: hash(input) });
const caseLimit = 100;
const triggerTarget = 'model-trigger';

function executionWidth(draft: WorkbenchExperimentDraft) {
  const requested = 'executionConcurrency' in draft ? draft.executionConcurrency : undefined;
  // Older trigger drafts accepted any positive integer.
  return Math.min(requested ?? ordinaryExecutionLimits.defaultConcurrency, ordinaryExecutionLimits.maxConcurrency);
}
const triggerEvaluator = { key: 'preset-skill-trigger', version: '1.0.0' } as const;
const triggerDescription = (content: string) => /^description:\s*(.+)$/m.exec(content)?.[1]?.trim() ?? content.trim().slice(0, 4000);
const pollInterval = 3_000;
const deferred = () => new Date(Date.now() + pollInterval).toISOString();
const workspace = (context: CallContext): WorkspaceContext => ({
  ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string' ? context.workspaceId : context.projectId,
});
const conflict = (message: string, code = 'WORKBENCH_CONFLICT') => workbenchError(code, message, 'conflict');
const unsupported = (message: string) => workbenchError('WORKBENCH_CAPABILITY_UNAVAILABLE', message, 'unsupported-operation');
const missing = () => workbenchError('WORKBENCH_RESOURCE_NOT_FOUND', 'Workbench resource not found.', 'not-found');
const noTrajectory = { async read() { throw unsupported('Only result evaluators are enabled for these workbench experiments.'); } };
const text = (value: unknown) => typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);

export function matchWorkbenchTrace(trace: ObservationTraceDetail, asset: WorkbenchAsset, templates: readonly WorkbenchCaseTemplate[]) {
  if (trace.status !== 'success' || trace.indexing) return;
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  const matchingSkill = trace.spans.some(({ attributes }) => {
    const name = attributes['skill.name'] ?? attributes.skillName ?? attributes.skill;
    const version = attributes['skill.version'] ?? attributes.skillVersion;
    return name === asset.name && (version === asset.version || version === String(asset.version) || version === 'v' + asset.version);
  });
  if (!matchingSkill) return;
  const input = root?.attributes.input ?? root?.attributes.query ??
    trace.spans.find(({ attributes }) => attributes.role === 'user')?.attributes.content;
  if (typeof input !== 'string' || !input.trim()) return;
  const candidates = templates.filter(item => item.input.trim() === input.trim());
  if (candidates.length !== 1) return;
  const explicit = [...trace.spans].reverse().find(({ attributes }) => attributes.output != null);
  const assistant = [...trace.spans].reverse().find(({ attributes }) => attributes.role === 'assistant' && attributes.content != null);
  const output = root?.attributes.output != null ? root : assistant ?? explicit;
  return output ? { caseId: candidates[0].id, traceId: trace.traceId, revision: trace.revision, spanId: output.spanId } : undefined;
}

type BaseMethods = 'getDataset' | 'getSkillVersion' | 'reportExperiment' | 'experimentCases' |
  'startExperiment' | 'cancelExperiment' | 'copyExperiment' | 'listExperiments' | 'createExperiment' | 'stopWatch' |
  'renameExperiment' | 'appendCases' | 'rescan' | 'retryResult' | 'deleteExperiment' | 'listPendingCancellations';

function status(record: NativeWorkbenchExperiment): ExperimentState {
  if (record.cancelled) return 'cancelled';
  if (!record.runId) return 'draft';
  if (record.cases.some(item => item.state === 'pending')) return 'running';
  return record.cases.some(item => item.state === 'completed') ? 'completed' : 'failed';
}
function view(record: NativeWorkbenchExperiment): WorkbenchExperiment {
  return { id: record.id, name: record.name, preset: record.draft.preset, status: status(record), review: optimizationSource(record),
    traceSource: record.draft.traceSource,
    caseCount: record.draft.preset === 'skill-ab' ? record.templates.length : record.cases.length, createdAt: record.createdAt };
}

function skillComparison(record: NativeWorkbenchExperiment): SkillExperimentComparison | undefined {
  if (record.draft.preset !== 'skill-ab') return undefined;

  const pairs = new Map<string, { caseA?: string; caseB?: string }>(record.templates.map(template => [template.id, {}]));
  let versionA: number | null = null;
  let versionB: number | null = null;
  for (const item of record.cases) {
    const pair = pairs.get(item.templateId);
    if (!pair) continue;

    if (item.comparisonSide === 'a') {
      pair.caseA = item.id;
      versionA = item.comparisonVersion ?? null;
    }
    if (item.comparisonSide === 'b') {
      pair.caseB = item.id;
      versionB = item.comparisonVersion ?? null;
    }
  }
  return { versionA, versionB, casePairs: [...pairs.values()] };
}

export function workbenchCatalog(records: Pick<WorkbenchTransactionalRecords, 'listCatalog'>) {
  return async (context: WorkspaceContext, ids?: readonly string[]) =>
    (await records.listCatalog(context, ids)).map(record => report(record).experiment);
}

function report(record: NativeWorkbenchExperiment): ExperimentReport {
  const state = status(record);
  const common = { dataset: record.dataset, evaluators: record.evaluators,
    evaluatorSettings: record.traceReplay?.evaluatorSettings, evaluatorDefaults: record.traceReplay?.evaluatorDefaults };
  const comparison = skillComparison(record);
  const device = record.runtime?.deviceSelection;
  const agentVersion = record.draft.traceSource === 'generate' ? record.draft.agentVersion : undefined;
  const model = 'model' in record.draft ? record.draft.model : undefined;
  const execution = record.dataset && { ...common, dataset: record.dataset, caseIds: record.templates.map(row => row.id), concurrency: executionWidth(record.draft),
    agentTimeoutSeconds: (record.runtime?.timeoutMs ?? record.trigger?.timeoutMs ?? 120000) / 1000 };
  const results = record.cases.flatMap(item => item.results.map(result => ({ ...result, traceId: item.selection?.traceId ?? item.runtimeTraceId })));
  const summary = summarizeExperimentList(state, record.cases.length, results);
  const review = optimizationSource(record);
  return {
    experiment: { id: record.id, name: record.name, state, createdAt: record.createdAt,
      skill: { name: record.asset.name, version: record.asset.version, preset: record.draft.preset, ...(model && { model }),
        ...(record.draft.disableSkill && { disabled: true }),
        ...(review && { failedCases: review.failed }), ...(record.replayedDraft && { draft: record.replayedDraft }) },
      ...(record.optimization && { optimization: record.optimization }),
      listSummary: { ...summary, agentName: device?.agent ?? record.runtime?.key, watchMode: Boolean(record.watch),
        partial: summary.partial || (state === 'completed' && record.cases.some(row => row.state === 'failed')) },
      plan: execution && device ? { ...execution, mode: 'device_execute_then_score', executionTarget: 'registered-device', deviceSelection: device,
          ...(agentVersion && { agentVersion }) }
        : execution && (record.runtime || record.trigger) ? { ...execution, mode: 'execute_then_score', executionTarget: record.runtime?.key ?? triggerTarget }
        : { ...common, mode: 'score_only', evidence: record.cases.flatMap(item => item.selection
          ? [{ ...item.selection, referenceOutput: item.expectedOutput }] : []) } },
    ...(record.runId && state !== 'draft' && { job: { id: record.runId, state,
      completedCases: record.cases.filter(item => item.state !== 'pending').length, totalCases: record.cases.length } }),
    results,
    ...(!record.cancelled && record.cases.some(item => item.traceLink) && { traceLinksPending: true }),
    ...(comparison && { skillComparison: comparison }),
  };
}

function visibleProgress(item: NativeWorkbenchCase, cancelled?: boolean): OrdinaryCaseExecution | undefined {
  if (!item.progress) return;
  return { ...item.progress, traceId: item.selection?.traceId ?? item.runtimeTraceId,
    ...(!cancelled && item.traceLink && { traceLinkPending: true }) };
}

function experimentCases(record: NativeWorkbenchExperiment, caseId?: string, page?: ExperimentCaseQuery): WorkbenchExperimentCases {
  const matching = record.cases.filter(item => !caseId || item.id === caseId);
  if (caseId && matching.length === 0) throw missing();
  const { rows: selected, pagination } = selectExperimentCasePage(matching, caseId ? undefined : page);
  return { id: record.id, name: record.name, watchMode: Boolean(record.watch), ...pagination, cases: selected.map(item => ({
    id: item.id, input: item.input, expectedOutput: item.expectedOutput,
    actualOutput: item.output === undefined ? undefined : text(item.output), traceId: item.selection?.traceId ?? item.runtimeTraceId,
    ...(item.selection && { executionSpanId: item.selection.executionSpanId ?? item.selection.spanId }),
    ...(item.progress && { progress: visibleProgress(item, record.cancelled) }),
    state: item.state === 'pending' ? (record.runningCaseIds?.includes(item.id) ? 'running' : 'queued') : item.state,
    ...(item.failure && { failure: item.failure }),
    ...(record.dataset && item.templateId && { datasetCaseId: item.templateId }),
    ...(item.comparisonSide && { comparisonSide: item.comparisonSide, comparisonVersion: item.comparisonVersion,
      comparisonCaseId: item.templateId }),
  })), results: selected.flatMap(item => item.results.map(result => ({
    ...result, id: resultId(item.id, result.evaluator), traceId: item.selection?.traceId ?? item.runtimeTraceId,
    humanScore: null, humanReason: null, humanBy: null, humanAt: null,
  }))) };
}

function receipt(record: NativeWorkbenchExperiment): WorkbenchCreatedExperiment {
  return { experiment: view(record), selectedCaseIds: record.draft.preset === 'skill-ab'
    ? record.templates.map(item => item.id)
    : record.cases.map(item => item.id) };
}
function matchTemplate(record: Pick<NativeWorkbenchExperiment, 'templates'>, caseId: string) {
  const selected = record.templates.find(item => item.id === caseId);
  if (!selected) throw workbenchError('WORKBENCH_CASE_NOT_FOUND', 'Select a case from the pinned dataset.', 'not-found');
  return selected;
}

function addCases(record: NativeWorkbenchExperiment, incoming: readonly NativeWorkbenchCase[]) {
  const keys = new Set(record.cases.map(item => item.selection?.traceId));
  const added = incoming.filter(item => {
    const id = item.selection?.traceId;
    if (keys.has(id)) return false;
    keys.add(id);
    return true;
  }).slice(0, Math.max(0, caseLimit - record.cases.length));
  return { experiment: { ...record, cases: [...record.cases, ...added] }, result: {
    added: added.length, reused: incoming.length - added.length, evaluating: Boolean(record.runId && added.length),
  } };
}

export function createNativeWorkbench(options: {
  records: WorkbenchRecords;
  catalog: SkillCatalogService;
  datasets: DatasetService;
  benchmark?: Pick<BenchmarkService, 'listDatasets' | 'listExperiments'>;
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators & { list(context: WorkspaceContext): Promise<readonly EvaluatorDescriptor[]> };
  observation: ObservationReader;
  evidence: ExperimentEvidence;
  reporter: ErrorReporter;
  runtime?: AgentTaskRuntime;
  device?: WorkbenchDeviceExecution;
  agentVersions?: ExperimentServiceDependencies['agentVersions'];
  triggerActivity?: {
    selectConfiguration(context: WorkspaceContext, configId?: string): Promise<string>;
    detect(context: WorkspaceContext, input: { configId: string; name: string; description: string; query: string; timeoutMs: number }): Promise<boolean>;
    listConfigurations(context: WorkspaceContext): Promise<readonly string[]>;
  };
}) {
  const { records, catalog, datasets, evaluators, observation, evidence, reporter, runtime, device, triggerActivity } = options;

  async function assetFiles(context: CallContext, asset: WorkbenchAsset) {
    if (asset.sessionId) throw missing();
    const skill = await catalog.getVersion(context, asset.name, asset.version, true);
    if (!skill.fileContents || !Object.keys(skill.fileContents).length) throw missing();
    return skill.fileContents;
  }

  async function resultEvaluators(context: WorkspaceContext) {
    const custom = await options.customEvaluators?.list(context) ?? [];
    return [...evaluators.list(), ...custom].filter(item => !item.required.includes('trajectory'));
  }

  function triggerCompatible(ref: EvaluatorRef) {
    const evaluator = evaluators.get(ref);
    return evaluator && ref.key !== 'skill-trigger-analyzer' && !evaluator.required.includes('trajectory');
  }

  function triggerEvaluators(input: readonly EvaluatorRef[] = []) {
    const extras = input.filter(ref => ref.key !== triggerEvaluator.key || ref.version !== triggerEvaluator.version);
    if (extras.length > 49 || new Set(input.map(ref => ref.key)).size !== input.length ||
        extras.some(ref => !triggerCompatible(ref))) {
      throw workbenchError('WORKBENCH_EVALUATOR_UNAVAILABLE', 'Select built-in result evaluators for trigger analysis.');
    }
    return [triggerEvaluator, ...extras.map(({ key, version }) => ({ key, version }))];
  }

  async function chooseEvaluators(context: WorkspaceContext, input?: readonly EvaluatorRef[], hasReferences = true) {
    const available = (await resultEvaluators(context)).filter(item => hasReferences || !item.required.includes('reference'));
    const selected = input ?? available.slice(0, 1);
    if (!selected.length || selected.length > 3 || new Set(selected.map(ref => hash(ref))).size !== selected.length ||
        selected.some(ref => !available.some(item => item.key === ref.key && item.version === ref.version))) {
      throw workbenchError('WORKBENCH_EVALUATOR_UNAVAILABLE', 'Select up to three registered result evaluators.');
    }
    const snapshots = await Promise.all(selected.filter(ref => !evaluators.get(ref)).map(ref =>
      options.customEvaluators!.resolve(context, ref.key, ref.version)));
    return { evaluators: selected.map(({ key, version }) => ({ key, version })),
      ...(snapshots.length && { customEvaluatorSnapshots: snapshots }) };
  }

  async function skillExecution(context: WorkspaceContext, draft: Extract<WorkbenchExperimentDraft, { executionTarget: string }>) {
    const target = (await device?.targets(context))?.find(item => item.key === draft.executionTarget);
    if (!target) throw unsupported('Select an online device that supports Skill version isolation.');
    if (draft.model && !target.models.includes(draft.model)) throw unsupported('The selected model is unavailable on this device.');
    if (draft.agentOptions) throw unsupported('This Workbench device supports default Agent options only.');
    if (executionWidth(draft) > (target.maxConcurrency ?? 1)) {
      throw unsupported('The requested concurrency exceeds the execution target limit.');
    }
    const timeoutMs = (draft.agentTimeoutSeconds ?? 120) * 1000;
    if (timeoutMs > (target.maxTimeoutSeconds ?? 300) * 1000) {
      throw unsupported('The requested timeout exceeds the execution target limit.');
    }
    return { key: target.key, version: target.version, timeoutMs,
      deviceSelection: { ...target.selection, ...(draft.model && { model: draft.model }) } };
  }

  function validateSkillFiles(name: string, version: number, files: Readonly<Record<string, string>>) {
    if (!isDeviceSkillExecution({ skill: { name, version, files } })) {
      throw workbenchError('WORKBENCH_SKILL_INPUT_INVALID', 'The Skill version has missing, invalid or oversized files.');
    }
  }

  async function freeze(context: WorkspaceContext, draft: AppendExperimentCase, template: WorkbenchCaseTemplate | undefined, id: string) {
    const source = { traceId: draft.traceId, revision: draft.revision, spanId: draft.spanId,
      ...(draft.executionSpanId && { executionSpanId: draft.executionSpanId }) };
    const pinned = await evidence.readOutputs(context, source, 'workbench:' + hash(source));
    const output = pinned.outputs.get(source.spanId);
    if (output == null) {
      throw workbenchError('WORKBENCH_TRACE_OUTPUT_MISSING', 'The selected Trace span does not have Agent output.');
    }
    const recordedInput = (pinned.inputForSpan ? pinned.inputForSpan(source.spanId) : pinned.input) ?? '';
    const input = template?.input ?? recordedInput;
    const expectedOutput = draft.referenceOutput ?? template?.expectedOutput ?? '';
    if (Buffer.byteLength(expectedOutput) > fieldLimit || Buffer.byteLength(text(output)) > fieldLimit ||
        Buffer.byteLength(input) > fieldLimit) {
      throw workbenchError('WORKBENCH_EVIDENCE_INVALID', 'The selected input, output or reference exceeds the size limit.');
    }
    return { id, input, expectedOutput, recordedInput, templateId: template?.id ?? id, output,
      selection: { ...source, caseId: id, referenceOutput: draft.referenceOutput },
      artifact: pinned.artifact, state: 'pending', results: [] } satisfies NativeWorkbenchCase;
  }

  async function readDataset(context: WorkspaceContext, asset: EvaluationAsset) {
    const dataset = await datasets.get(context, asset.id, asset.revision);
    if (dataset.digest !== asset.digest) throw conflict('The selected dataset revision does not match its digest.');
    return dataset;
  }

  async function createComparison(context: WorkspaceContext, asset: WorkbenchAsset, draft: WorkbenchExperimentDraft, key: string):
    Promise<NativeWorkbenchExperiment> {
    if (draft.preset !== 'skill-ab' || !('executionTarget' in draft)) throw unsupported('Choose a Skill comparison plan.');
    const execution = await skillExecution(context, draft);
    const compareVersion = draft.compareVersion;
    const enabledA = draft.versionAEnabled !== false;
    const enabledB = draft.versionBEnabled !== false;
    if ((!enabledA && !enabledB) || (enabledB && (compareVersion === undefined ||
        enabledA && compareVersion === asset.version))) {
      throw workbenchError('WORKBENCH_COMPARE_VERSIONS_INVALID', '请选择至少一个组；同时启用两组时须选择不同的 Skill 版本。');
    }
    const current = enabledA ? await assetFiles(context, asset) : undefined;
    const compared = enabledB && compareVersion !== undefined
      ? await assetFiles(context, compareVersion === asset.version ? asset : { name: asset.name, version: compareVersion })
      : undefined;
    const comparisonFiles = { ...(current && { a: current }), ...(compared && { b: compared }) };
    if (current) validateSkillFiles(asset.name, asset.version, current);
    if (compared) validateSkillFiles(asset.name, compareVersion!, compared);
    const name = draft.name || asset.name;
    const selection = await chooseEvaluators(context, draft.evaluators);
    let templates: WorkbenchCaseTemplate[];
    let dataset: EvaluationAsset | undefined;
    if (draft.traceSource === 'generate') {
      const document = await readDataset(context, draft.dataset);
      const casesById = new Map(document.cases.map(item => [item.id, item]));
      if (!draft.caseIds.length || draft.caseIds.length > caseLimit || new Set(draft.caseIds).size !== draft.caseIds.length) {
        throw workbenchError('WORKBENCH_INVALID_CASES', 'Select unique cases from the pinned dataset.');
      }
      templates = draft.caseIds.map(caseId => {
        const item = casesById.get(caseId);
        if (!item) throw workbenchError('WORKBENCH_CASE_NOT_FOUND', 'Select a case from the pinned dataset.', 'not-found');
        return { id: item.id, input: item.input, expectedOutput: item.expectedOutput };
      });
      dataset = draft.dataset;
    } else {
      templates = [];
      if (!draft.traces.length || draft.traces.length > caseLimit || new Set(draft.traces.map(item => item.traceId)).size !== draft.traces.length) {
        throw workbenchError('WORKBENCH_INVALID_CASES', '请选择不同的 Trace 作为对比用例。');
      }
      for (const { traceId, revision } of draft.traces) {
        const trace = await observation.getTraceDetail(context, traceId);
        if (trace.revision !== revision || trace.indexing) throw conflict('The selected Trace revision has changed or is still being indexed.');
        const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
        const input = root?.attributes.input ?? root?.attributes.query ??
          trace.spans.find(({ attributes }) => attributes.role === 'user')?.attributes.content;
        const output = traceJobOutput(trace.spans, trace.rootSpanId);
        templates.push({ id: traceId, input: typeof input === 'string' ? input : '', expectedOutput: text(output) });
      }
    }
    if (templates.some(item => !item.input.trim() || !item.expectedOutput.trim() ||
        Buffer.byteLength(item.expectedOutput) > fieldLimit || Buffer.byteLength(item.input) > fieldLimit)) {
      throw workbenchError('WORKBENCH_INVALID_CASES', 'Selected cases require a bounded input and reference answer.');
    }
    if (!dataset) {
      const saved = await datasets.create(context, {
        name: name.slice(0, 100), targetSkill: asset.name, cases: templates,
      }, 'workbench-ab:' + key.slice(0, 64));
      dataset = { id: saved.id, revision: saved.revision, digest: saved.digest };
    }
    const sides = [
      { comparisonSide: 'a' as const, comparisonVersion: enabledA ? asset.version : undefined },
      { comparisonSide: 'b' as const, comparisonVersion: enabledB ? compareVersion : undefined },
    ];
    return {
      id: workbenchNativeIds.experiment + randomUUID(), asset, name, draft, dataset, templates, ...selection,
      createdAt: now(), runtime: { ...execution, comparisonFiles },
      cases: templates.flatMap(item => sides.map(side => ({
        id: item.id + ':' + side.comparisonSide, templateId: item.id, input: item.input, expectedOutput: item.expectedOutput,
        ...side, state: 'pending', results: [],
      }))),
    };
  }

  async function createRecord(context: WorkspaceContext, asset: WorkbenchAsset, draft: WorkbenchExperimentDraft, key: string) {
    if ('executionConcurrency' in draft && draft.executionConcurrency !== undefined &&
        (!Number.isInteger(draft.executionConcurrency) || draft.executionConcurrency < 1 ||
          draft.executionConcurrency > ordinaryExecutionLimits.maxConcurrency)) {
      throw workbenchError('WORKBENCH_INVALID_INPUT', 'Invalid execution concurrency.');
    }
    if (draft.evaluatorConfigs || draft.evaluatorExecutionConfig) throw unsupported('Custom evaluator options are unavailable for this result evaluator.');
    if ((draft.disableSkill || ('agentVersion' in draft && draft.agentVersion)) &&
        (draft.preset !== 'use-case' || draft.traceSource !== 'generate')) throw invalidWorkbench();
    if (draft.preset === 'skill-ab') return createComparison(context, asset, draft, key);
    const files = await assetFiles(context, asset);
    if (draft.traceSource === 'generate' && !draft.dataset) {
      throw workbenchError('WORKBENCH_REFERENCE_DATASET_REQUIRED', 'Select a dataset to generate Traces.');
    }
    const dataset = draft.dataset && await readDataset(context, draft.dataset);
    const selected = draft.traceSource === 'existing' ? draft.evidence.map(row => row.caseId) : draft.caseIds;
    if (new Set(selected).size !== selected.length || selected.length < 1 || selected.length > caseLimit ||
        (draft.traceSource === 'existing' && draft.caseIds && (!dataset || draft.caseIds.length !== selected.length ||
          draft.caseIds.some(id => !selected.includes(id))))) {
      throw workbenchError('WORKBENCH_INVALID_CASES', 'Select unique cases from the chosen source.');
    }
    const candidates = dataset?.cases.filter(item => selected.includes(item.id)) ?? [];
    if (dataset && (candidates.length !== selected.length || candidates.some(item =>
        (draft.traceSource === 'generate' && !item.expectedOutput.trim()) ||
        Buffer.byteLength(item.expectedOutput) > fieldLimit || Buffer.byteLength(item.input) > fieldLimit))) {
      throw workbenchError('WORKBENCH_INVALID_CASES', 'Selected cases require a bounded input and reference answer.');
    }
    const templates = candidates.map(({ id, input, expectedOutput }) => ({ id, input, expectedOutput }));
    const hasReferences = draft.traceSource === 'generate' || draft.evidence.every(row =>
      (row.referenceOutput ?? templates.find(item => item.id === row.caseId)?.expectedOutput)?.trim());
    const record: NativeWorkbenchExperiment = {
      id: workbenchNativeIds.experiment + randomUUID(), name: draft.name || asset.name,
      draft, asset, dataset: draft.dataset, templates,
      ...(draft.preset === 'trigger' ? { evaluators: triggerEvaluators(draft.evaluators) } : await chooseEvaluators(context, draft.evaluators, hasReferences)),
      createdAt: now(), cases: [],
    };
    if (draft.preset === 'trigger') {
      if (!triggerActivity || draft.executionTarget !== triggerTarget || !draft.model || draft.agentOptions) {
        throw unsupported('Select the configured model trigger execution target.');
      }
      if (candidates.some(item => typeof item.values.should_trigger !== 'boolean') ||
        !candidates.some(item => item.values.should_trigger === true) || !candidates.some(item => item.values.should_trigger === false)) {
        throw workbenchError('WORKBENCH_INVALID_CASES', 'Select positive and negative trigger cases and the Skill trigger evaluator.');
      }
      const description = triggerDescription(files['SKILL.md']);
      const configId = await triggerActivity.selectConfiguration(context, draft.model);
      record.trigger = { configId, description, timeoutMs: (draft.agentTimeoutSeconds ?? 30) * 1000 };
      record.cases = candidates.map(item => ({ id: item.id, input: item.input,
        expectedOutput: item.values.should_trigger ? 'trigger' : 'skip', templateId: item.id, state: 'pending', results: [] }));
      return record;
    }
    if (draft.traceSource === 'existing') {
      const cases = [];
      for (const selection of draft.evidence) {
        const template = dataset ? matchTemplate(record, selection.caseId) : undefined;
        const item = await freeze(context, selection, template, selection.caseId);
        cases.push(item);
        // Watch and rescan use the original Trace input when there is no dataset.
        if (!dataset) templates.push({ id: item.id, input: item.input, expectedOutput: item.expectedOutput });
      }
      record.cases = cases;
      if (draft.watchMode) {
        if (asset.version < 1) throw workbenchError('WORKBENCH_WATCH_VERSION_REQUIRED', 'Watch Mode requires a published Skill version.');
        record.watch = { since: now(), cursor: '', dueAt: now() };
      }
    } else {
      const execution = await skillExecution(context, draft);
      if (draft.agentVersion) {
        const { platform, agent } = execution.deviceSelection;
        await validateAgentVersion(context, { platform, agentName: agent }, draft.agentVersion, options.agentVersions);
      }
      if (!draft.disableSkill) validateSkillFiles(asset.name, asset.version, files);
      record.runtime = { ...execution, files: draft.disableSkill ? {} : files };
      record.cases = templates.map(item => ({ ...item, templateId: item.id, state: 'pending', results: [] }));
    }
    return record;
  }

  async function scan(context: WorkspaceContext, record: NativeWorkbenchExperiment, cursor = record.watch?.cursor ?? '') {
    const since = record.watch?.since ?? record.createdAt;
    const page = await observation.listIndexedTraceDetails(context, { cursor, limit: 50, ownReceiptsOnly: true });
    const additions: NativeWorkbenchCase[] = [];
    const seen = new Set(record.cases.map(item => item.selection?.traceId));
    for (const item of page.items) {
      if (additions.length + record.cases.length >= caseLimit) break;
      if (seen.has(item.traceId) || item.startedAt < since) continue;
      const selection = matchWorkbenchTrace(item, record.asset, record.templates);
      if (!selection) continue;
      try {
        additions.push(await freeze(context, selection, matchTemplate(record, selection.caseId),
          'watch-' + hash([selection.caseId, selection.traceId]).slice(0, 48)));
        seen.add(item.traceId);
      } catch (error) {
        if (!(error instanceof ApplicationError) || !['invalid-input', 'not-found', 'conflict', 'payload-too-large'].includes(error.definition.category)) throw error;
        reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id });
      }
    }
    // Indexed pages are sorted by Trace ID, so earlier timestamps can occur on any page.
    return { additions, cursor: page.nextCursor ?? '' };
  }

  // Keep the public Case ID stable. Device commands need a separate ID per side and execution attempt.
  function skillExecutor(record: NativeWorkbenchExperiment, item: NativeWorkbenchCase): ExperimentExecutor | undefined {
    const execution = record.runtime;
    if (!execution || item.output !== undefined) return;
    return {
      key: execution.key, version: execution.version,
      async executeCase(context, input) {
        const files = 'files' in execution ? execution.files : item.comparisonSide && execution.comparisonFiles[item.comparisonSide];
        const version = record.draft.disableSkill ? undefined : item.comparisonSide ? item.comparisonVersion : record.asset.version;
        if (version !== undefined && !files) {
          throw workbenchError('WORKBENCH_SKILL_SNAPSHOT_REQUIRED', 'No Skill snapshot was pinned for this comparison group.');
        }
        let run;
        if (execution.deviceSelection && device) {
          run = await device.execute(context, {
            ...input, caseId: hash([item.id, item.executionAttempt]), deviceSelection: execution.deviceSelection,
            skillExecution: { skill: files && version !== undefined ? { name: record.asset.name, version, files } : null },
          });
        } else if (!execution.deviceSelection && runtime && execution.key === runtime.key && execution.version === runtime.version && files) {
          run = await runtime.run(context, { agentKey: runtime.key, timeoutMs: input.timeoutMs,
            prompt: 'Follow the Skill files in this fixed snapshot when answering the selected case.\n' +
              JSON.stringify({ files, input: item.input }) });
        } else {
          throw workbenchError('WORKBENCH_RUNTIME_UNAVAILABLE', 'The pinned Workbench runtime is unavailable.', 'unavailable');
        }
        if (!run.text || Buffer.byteLength(run.text) > fieldLimit) {
          throw workbenchError('WORKBENCH_RUNTIME_OUTPUT_INVALID', 'The selected runtime did not return a bounded Agent response.');
        }
        return run;
      },
    };
  }

  async function score(context: WorkspaceContext, record: NativeWorkbenchExperiment, item: NativeWorkbenchCase,
    saveAnswer: (row: NativeWorkbenchCase) => Promise<void>, onAnswered: () => void): Promise<NativeWorkbenchCase> {
    const { retryEvaluator, ...savedCase } = item;
    const selected = retryEvaluator ? [retryEvaluator] : record.evaluators;
    let output = item.output;
    let runtimeTraceId = item.runtimeTraceId;
    let sourceTrial = item.sourceTrial;
    let progress: OrdinaryCaseExecution | undefined;
    function finish(updated: EvaluatorResult[]): NativeWorkbenchCase {
      const available = [...updated, ...item.results];
      const results = retryEvaluator ? record.evaluators.flatMap(ref =>
        available.find(row => row.evaluator.key === ref.key && row.evaluator.version === ref.version) ?? []) : updated;
      const traceLink = runtimeTraceId ? undefined : item.traceLink ?? (device?.resolveSourceTrace && !retryEvaluator
        ? pendingTraceLink([{ caseId: item.id, sourceTrial, traceId: runtimeTraceId }], Date.now()) : undefined);
      return { ...savedCase, failure: undefined, output, runtimeTraceId, sourceTrial, progress, traceLink, results,
        state: results.some(row => row.status === 'scored') ? 'completed' : 'failed' };
    }
    try {
      const results: EvaluatorResult[] = [];
      if (record.trigger) {
        if (!retryEvaluator && !triggerActivity) throw unsupported('The configured trigger execution target is unavailable.');
        const triggered = retryEvaluator ? item.output === 'trigger'
          : await triggerActivity!.detect(context, { ...record.trigger, name: record.asset.name, query: item.input });
        output = triggered ? 'trigger' : 'skip';
        if (selected.some(ref => ref.key === triggerEvaluator.key)) {
          const analyzer = evaluators.get({ key: 'skill-trigger-analyzer', version: triggerEvaluator.version });
          if (!analyzer) throw unsupported('The registered Skill trigger evaluator is unavailable.');
          const assessed = await analyzer.evaluate(context, { caseId: item.id, skillTrigger: {
            skillName: record.asset.name, expected: item.expectedOutput === 'trigger', decision: { triggered },
          } }, noTrajectory);
          results.push({ ...assessed, evaluator: triggerEvaluator });
        }
      }
      if (retryEvaluator && !runtimeTraceId && sourceTrial && device?.resolveSourceTrace) {
        // A manual retry can use evidence that arrived after the automatic lookup window.
        try {
          runtimeTraceId = await device.resolveSourceTrace(context, sourceTrial);
        } catch (error) {
          context.signal?.throwIfAborted();
          reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id });
        }
      }
      const additional = record.trigger ? selected.filter(ref => ref.key !== triggerEvaluator.key) : selected;
      if (!additional.length) return finish(results);
      const provider = skillExecutor(record, item);
      const scorers = getExperimentEvaluators(evaluators, additional, !!record.traceReplay?.ordinary, record.customEvaluatorSnapshots, options.customEvaluators);
      const graded = await trackOrdinaryCase(additional, Boolean(provider), async current => {
        // Workbench stores the answer and results once, outside the public progress object.
        const { actualOutput, partialResults: _partial, sourceTrial: source, ...summary } = current;
        progress = summary;
        if (actualOutput !== undefined && output === undefined) {
          output = actualOutput;
          runtimeTraceId = current.traceId;
          sourceTrial = source;
          await saveAnswer({ ...item, output, runtimeTraceId, sourceTrial, progress });
        }
      }, update => evaluateExperimentCase(context, record.runId!, {
        ...item.evaluationInputs, id: item.id, input: item.input, recordedInput: item.recordedInput ?? item.input,
        datasetInput: record.dataset ? item.input : undefined, reference: item.expectedOutput,
        output, sourceTrial, artifact: item.artifact, traceId: item.selection?.traceId ?? runtimeTraceId,
      }, scorers, provider, record.runtime?.deviceSelection, evidence.readTrajectory, context.principalId, record.traceReplay,
      { concurrency: executionWidth(record.draft), agentTimeoutSeconds: record.runtime && record.runtime.timeoutMs / 1000, onAnswered },
      update, { traceUnavailable: !retryEvaluator && item.progress?.traceUnavailable }));
      return finish([...results, ...graded.map(({ sourceTrial: _source, traceId: _trace, actualOutput: _answer, ...result }) => result)]);
    } catch (error) {
      context.signal?.throwIfAborted();
      const detail = reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id }).response;
      const results = selected.map(evaluator => ({ caseId: item.id, evaluator, status: 'unscored' as const,
        failureCode: detail.code, reason: detail.message + ' · ' + detail.code + (detail.error_id ? ' · ' + detail.error_id : '') }));
      const failed = finish(results);
      if (output === undefined) failed.failure = { code: detail.code, message: detail.message, errorId: detail.error_id };
      return failed;
    }
  }

  // Pre-upgrade Harbor cases have a saved answer but no progress marker. Enqueue once on first access.
  async function readExperiment(context: CallContext, id: string) {
    const ctx = workspace(context);
    const record = await records.getExperiment(ctx, id);
    const legacy = (item: NativeWorkbenchCase) => item.sourceTrial && !item.progress && !item.runtimeTraceId &&
      !item.selection && !item.traceLink && (item.state === 'completed' || item.state === 'failed');
    if (!device?.resolveSourceTrace || !record.runId || record.cancelled || !record.cases.some(legacy)) return record;
    return records.changeExperiment(ctx, id, undefined, current => {
      const experiment = current.cancelled ? current : { ...current, cases: current.cases.map(item => !legacy(item) ? item : {
        ...item, traceLink: pendingTraceLink([{ caseId: item.id, sourceTrial: item.sourceTrial }], Date.now()),
        progress: { phase: 'result' as const, startedAt: current.createdAt, updatedAt: now(),
          evaluators: item.results.map(row => ({ ...row.evaluator, state: row.status })) },
      }) };
      return { experiment, result: experiment };
    });
  }

  async function changeWithGrading<R>(context: CallContext, id: string, operation: WorkbenchOperation,
    update: (record: NativeWorkbenchExperiment) => { experiment: NativeWorkbenchExperiment; result: R }) {
    const ctx = workspace(context);
    await records.getExperiment(ctx, id);
    const saved = await records.operation<R>(ctx, operation);
    if (saved !== undefined) return saved;
    await prepareGrading(evaluators);
    return records.changeExperiment(ctx, id, operation, update);
  }

  const readCaseEvidence: WorkbenchCaseEvidenceReader['readCaseEvidence'] = async (context, id, caseId) => {
    const record = await readExperiment(context, id);
    const detail = experimentCases(record, caseId);
    const item = record.cases.find(row => row.id === caseId);
    if (!item) throw missing();
    if (item.selection) {
      if (!item.artifact) throw missing();
      // The output span is a navigation target. Only an explicit execution scopes diagnosis.
      detail.cases[0].executionSpanId = item.selection.executionSpanId;
      return { detail, pinned: { traceId: item.selection.traceId, revision: item.selection.revision, artifact: item.artifact } };
    }
    const { asset, runtime, draft } = record;
    const trigger = draft.preset === 'trigger' && record.trigger?.description.trim() &&
      (item.output === 'trigger' || item.output === 'skip') && (item.expectedOutput === 'trigger' || item.expectedOutput === 'skip')
      ? { description: record.trigger.description } : undefined;
    const evidence = { detail, ...(trigger && { trigger }) };
    const files = draft.preset === 'use-case' && item.runtimeTraceId && runtime?.deviceSelection && 'files' in runtime
      ? runtime.files : undefined;
    // A catalog label alone is not execution evidence. A draft can share its base version's label.
    if (!record.runId || item.output === undefined || draft.disableSkill || draft.traceSource !== 'generate') return { detail };
    // Drafts can be diagnosed from their recorded routing decision without attributing it to the base version.
    if (asset.sessionId || !asset.version || record.optimization || record.replayedDraft ||
        !trigger && !isDeviceSkillExecution({ skill: { ...asset, files } })) return evidence;
    const { name, version } = asset;
    try {
      const saved = await catalog.getVersion(context, name, version, true);
      // The routing model received only the description, never the Skill's workflow files.
      const matches = trigger ? trigger.description === triggerDescription(saved.content) : isDeepStrictEqual(files, saved.fileContents);
      if (saved.name === name && saved.version === version && matches &&
          /^sha256:[0-9a-f]{64}$/.test(saved.skill.digest)) {
        return { ...evidence, skill: { name, version, digest: saved.skill.digest } };
      }
    } catch (error) {
      if (!(error instanceof ApplicationError) || !['not-found', 'forbidden'].includes(error.definition.category)) throw error;
    }
    return evidence;
  };

  const implementation: Pick<WorkbenchService, BaseMethods> & WorkbenchComparisonService = {
    getDataset: (context, id, revision) => datasets.get(workspace(context), id, revision),
    getSkillVersion: (context, name, version, includeFiles) => catalog.getVersion(context, name, version, includeFiles),
    async listExperiments(context, asset, reuseFromId) {
      const ctx = workspace(context);
      const [skill, rows, available, reuse, triggerModels, deviceTargets, benchmarks, runs, traceReviews] = await Promise.all([catalog.getSkill(context, asset.name),
        records.listExperiments(ctx, asset), datasets.list(ctx, { limit: 100 }),
        reuseFromId ? records.getExperiment(ctx, reuseFromId) : undefined, triggerActivity?.listConfigurations(ctx) ?? [], device?.targets(ctx) ?? [],
        options.benchmark?.listDatasets?.(ctx) ?? [], options.benchmark?.listExperiments(ctx, undefined, asset) ?? [],
        records.traceReviews?.list(ctx, traceSkillKey(asset)) ?? []]);
      if (reuse && (reuse.asset.name !== asset.name || reuse.asset.version !== asset.version)) throw conflict('The experiment uses another Skill version.');
      const experiments = rows.map(view);
      for (const run of runs) {
        const pinned = run.plan.agentSkill;
        if (pinned?.name !== asset.name || pinned.version !== asset.version) continue;
        experiments.push({ id: run.id, name: run.name, preset: pinned.compare ? 'skill-ab' : 'use-case',
          status: run.state, traceSource: 'generate', caseCount: run.plan.caseIds.length, createdAt: run.createdAt });
      }
      return {
        experiments: [...experiments, ...traceReviews.map(r => r.experiment)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), reusableDraft: reuse?.draft, versions: skill.versions.map(item => item.version),
        evaluatorOptionsSupported: false,
        datasets: [...available.items.filter(item => item.datasetKind === 'ideal_output')
          .map(({ id, revision, digest, name, caseCount, tags }) => ({ id, revision, digest, name, caseCount, datasetKind: 'ideal_output' as const,
            eligiblePresets: tags.includes('skill-trigger') ? ['trigger'] as const : ['use-case', 'skill-ab'] as const })),
          ...benchmarks.filter(item => item.benchmark.adapterKey === 'harbor' && item.benchmark.status === 'ready')
            .map(({ id, revision, digest, name, caseCount }) => ({ id, revision, digest, name, caseCount, datasetKind: 'benchmark' as const,
              eligiblePresets: ['use-case', 'skill-ab'] as const }))],
        evaluators: [...(await resultEvaluators(ctx))
          .map(({ key, version }) => ({ key, version, eligiblePresets: triggerModels.length && triggerCompatible({ key, version })
            ? ['use-case', 'skill-ab', 'trigger'] as const : ['use-case', 'skill-ab'] as const })),
          ...(triggerModels.length ? [{ ...triggerEvaluator, eligiblePresets: ['trigger'] as const }] : [])],
        executionTargets: [...deviceTargets.map(({ selection, ...target }) => target),
          ...(triggerModels.length ? [{ key: triggerTarget, version: '1', platform: 'model', models: triggerModels,
            supportsSkillSnapshot: true, supportsTriggerRouting: true, maxConcurrency: ordinaryExecutionLimits.maxConcurrency }] : [])],
      };
    },
    async createExperiment(context, asset, draft, key) {
      const ctx = workspace(context);
      const operation = op('create', key, [asset, draft]);
      const saved = await records.operation<NativeWorkbenchExperiment>(ctx, operation);
      return receipt(saved ?? await records.createExperiment(ctx, await createRecord(ctx, asset, draft, operation.key), operation));
    },
    async reportExperiment(context, id) { return report(await readExperiment(context, id)); },
    async experimentCases(context, id, caseId, page) {
      return experimentCases(await readExperiment(context, id), caseId, page);
    },
    async startExperiment(context, id, key) {
      return changeWithGrading(context, id, op(id + ':start', key, null), record => {
        if (record.runId || record.cancelled) throw conflict('The experiment was already started.');
        const runId = record.runtime?.deviceSelection ? record.id : randomUUID();
        return { experiment: { ...record, runId, ...(record.watch && { watch: { ...record.watch, since: now() } }) }, result: { id: runId } };
      });
    },
    cancelExperiment(context, id) {
      return records.changeExperiment(workspace(context), id, undefined, record => {
        const experiment: NativeWorkbenchExperiment = { ...record, cancelled: true, watch: undefined, runningCaseIds: undefined,
          cases: record.cases.map(item => item.state === 'pending' ? { ...item, state: 'cancelled' } : item) };
        return { experiment, result: report(experiment) };
      });
    },
    async copyExperiment(context, id, key) {
      const ctx = workspace(context);
      const operation = op(id + ':copy', key, null);
      const existing = await records.operation<NativeWorkbenchExperiment>(ctx, operation);
      if (existing) return { id: existing.id, runId: existing.runId! };
      const source = await records.getExperiment(ctx, id);
      await prepareGrading(evaluators);
      const nextId = workbenchNativeIds.experiment + randomUUID();
      const record = await records.createExperiment(ctx, { ...source, id: nextId,
        replayedDraft: source.optimization ?? source.replayedDraft, optimization: undefined, findings: undefined,
        createdAt: now(), runId: source.runtime?.deviceSelection ? nextId : randomUUID(), cancelled: false, watch: undefined, runningCaseIds: undefined,
        cases: source.cases.map(item => ({ ...item, failure: undefined, executionAttempt: undefined, retryEvaluator: undefined, output: source.runtime || source.trigger ? undefined : item.output, runtimeTraceId: undefined, sourceTrial: undefined, progress: undefined, traceLink: undefined, results: [], state: 'pending' })),
      }, operation);
      return { id: record.id, runId: record.runId! };
    },
    stopWatch(context, id) {
      return records.changeExperiment(workspace(context), id, undefined, record => ({
        experiment: { ...record, watch: undefined }, result: { watchMode: false },
      }));
    },
    renameExperiment(context, id, name) {
      return records.changeExperiment(workspace(context), id, undefined, record => ({ experiment: { ...record, name }, result: { name } }));
    },
    async appendCases(context, id, input, key) {
      const ctx = workspace(context);
      const operation = op(id + ':append', key, input);
      const saved = await records.operation<Awaited<ReturnType<WorkbenchService['appendCases']>>>(ctx, operation);
      if (saved) return saved;
      const record = await records.getExperiment(ctx, id);
      if (record.cancelled || record.runtime) throw unsupported('Append archived cases to an active existing-Trace experiment.');
      const additions: NativeWorkbenchCase[] = [];
      for (const selection of input) {
        const caseId = 'append-' + hash([selection.caseId, selection.traceId]).slice(0, 48);
        additions.push(await freeze(ctx, selection, matchTemplate(record, selection.caseId), caseId));
      }
      return records.changeExperiment(ctx, id, operation, current => {
        if (current.cancelled) throw conflict('The experiment was cancelled.');
        return addCases(current, additions);
      });
    },
    async rescan(context, id, key) {
      const ctx = workspace(context);
      const operation = op(id + ':rescan', key, null);
      const saved = await records.operation<Awaited<ReturnType<WorkbenchService['rescan']>>>(ctx, operation);
      if (saved) return saved;
      const record = await records.getExperiment(ctx, id);
      if (record.cancelled || record.runtime) throw unsupported('Rescan is available for experiments based on archived Traces.');
      const additions: NativeWorkbenchCase[] = [];
      let cursor = '';
      for (let page = 0; page < 20 && record.cases.length + additions.length < caseLimit; page++) {
        const next = await scan(ctx, { ...record, cases: [...record.cases, ...additions] }, cursor);
        additions.push(...next.additions);
        cursor = next.cursor;
        if (!cursor) break;
      }
      return records.changeExperiment(ctx, id, operation, current => {
        if (current.cancelled || Boolean(record.watch) !== Boolean(current.watch)) throw conflict('The watch configuration changed.');
        return addCases(current, additions);
      });
    },
    async retryResult(context, id, outputId, key) {
      return changeWithGrading(context, id, op(id + ':retry', key, outputId), record => {
        if (!record.runId || record.cancelled) throw conflict('The experiment cannot accept a score retry.');
        const selected = record.cases.find(item => item.results.some(row => resultId(item.id, row.evaluator) === outputId));
        if (!selected) throw missing();
        if (selected.state === 'pending') throw conflict('Wait for the pending case evaluation to finish.');
        if ((record.runtime || record.trigger) && selected.output === undefined) throw conflict('The case has no saved Agent output to rescore.');
        const target = selected.results.find(row => resultId(selected.id, row.evaluator) === outputId)!;
        return { experiment: { ...record, cases: record.cases.map(item => item === selected
          ? { ...item, retryEvaluator: target.evaluator, state: 'pending', results: item.results.filter(row => row !== target) } : item) },
        result: { id: outputId, state: 'queued' as const } };
      });
    },
    async retryComparisonCase(context, id, caseId, key) {
      return changeWithGrading(context, id, op(id + ':retry-case', key, caseId), record => {
        if (!record.runId || record.cancelled || record.cases.some(item => item.state === 'pending')) {
          throw conflict('Wait for the current comparison to finish before rerunning a group.');
        }
        const target = record.cases.find(item => item.id === caseId && item.comparisonSide);
        if (!target) throw missing();
        return { experiment: { ...record, cases: record.cases.map(item => item.id === target.id
          ? { ...item, failure: undefined, executionAttempt: randomUUID(), output: undefined, runtimeTraceId: undefined, sourceTrial: undefined, progress: undefined, traceLink: undefined, state: 'pending', results: [] } : item) },
        result: { id: randomUUID(), state: 'queued' as const } };
      });
    },
    deleteExperiment(context, id) {
      return records.changeExperiment(workspace(context), id, undefined, record => ({
        experiment: { ...record, watch: undefined, deleted: true }, result: { deleted: true, cancellationPending: false },
      }));
    },
    async listPendingCancellations() { return { items: [] }; },
  };

  return {
    service: implementation,
    readCaseEvidence,
    async workOnce(context: WorkspaceContext) {
      const claim = await records.claim(context, randomUUID());
      if (!claim) return false;
      const record = claim.experiment;
      const lease = new AbortController();
      const signal = context.signal ? AbortSignal.any([context.signal, lease.signal]) : lease.signal;
      const owner = { ...context, principalId: claim.ownerId, signal };
      let renewal: Promise<void> = Promise.resolve();
      let checking = false;
      const timer = setInterval(() => {
        if (checking || signal.aborted) return;
        checking = true;
        renewal = records.renew(context, claim).then(valid => { if (!valid) lease.abort(); }, () => lease.abort())
          .finally(() => { checking = false; });
      }, 5_000);
      try {
        const pending = record.cases.filter(item => item.state === 'pending');
        const due = dueTraceLinks(record.cases.flatMap(row => row.traceLink ?? []), Date.now());
        if (due.length) {
          const found = device?.resolveSourceTrace ? await resolveTraceLinks(owner, due, device.resolveSourceTrace,
            error => reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id })) : new Map<string, string>();
          if (!signal.aborted) await records.finish(context, claim, current => applyWorkbenchLinks(current, due, found, Date.now()));
        } else if (pending.length) {
          const width = executionWidth(record.draft);
          // Preserve the single-case claim for serial jobs. Parallel Skill runs release
          // the device slot on ANSWER_SAVED, while the lease still covers grading.
          const batch = width === 1 ? pending.slice(0, 1) : pending;
          const checkpoint = async (update: (current: NativeWorkbenchExperiment) => NativeWorkbenchExperiment) => {
            if (!await records.checkpoint(context, claim, update)) lease.abort();
            signal.throwIfAborted();
          };
          await checkpoint(current => ({ ...current, runningCaseIds: batch.slice(0, width).map(item => item.id) }));
          const first = new Set(batch.slice(0, width));
          await runCasePool(batch, width, signal, async (item, onAnswered) => {
            if (!first.has(item)) await checkpoint(current => ({
              ...current, runningCaseIds: [...(current.runningCaseIds ?? []), item.id],
            }));
            const result = await score(owner, record, item, answer => checkpoint(current => ({
              ...current, cases: current.cases.map(row => row.id === item.id && row.state === 'pending' ? answer : row),
            })), onAnswered);
            signal.throwIfAborted();
            await checkpoint(current => ({
              ...current,
              runningCaseIds: current.runningCaseIds?.filter(id => id !== item.id),
              cases: current.cases.map(row => row.id === item.id && row.state === 'pending' ? result : row),
            }));
          });
          if (!signal.aborted) await records.finish(context, claim, current => finishWorkbenchBatch(current, record, Date.now()));
        } else if (record.watch) {
          try {
            const page = await scan(owner, record);
            if (!signal.aborted) await records.finish(context, claim, current => {
              if (!current.watch || current.cancelled || current.deleted || record.watch?.since !== current.watch.since) return current;
              const { experiment } = addCases(current, page.additions);
              return { ...experiment, watch: experiment.cases.length >= caseLimit ? undefined : {
                ...current.watch, cursor: page.cursor, dueAt: page.cursor ? now() : deferred(),
              } };
            });
          } catch (error) {
            if (!signal.aborted) {
              reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id });
              await records.finish(context, claim, current => !current.watch ? current :
                { ...current, watch: { ...current.watch, dueAt: deferred() } });
            }
          }
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        clearInterval(timer);
        await renewal;
      }
      return true;
    },
  };
}
