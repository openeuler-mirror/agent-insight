import { selectExperimentCasePage } from './experiment-case-page';
import { createHash, randomUUID } from 'node:crypto';
import { isDeviceSkillExecution } from '../../foundation/device-protocol/evaluation-execution';
import type { AgentRuntimeOutput, AgentTaskRuntime } from '../../foundation/agent-runtime/interfaces/agent-runtime';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import type { DatasetService } from '../interfaces/dataset-service';
import type { EvaluationAsset, EvaluatorDescriptor, EvaluatorRef, EvaluatorRegistry, EvaluatorResult } from '../interfaces/evaluation-service';
import type { AppendExperimentCase } from '../interfaces/experiment-management-service';
import type { ExperimentReport, ExperimentState, SkillExperimentComparison } from '../interfaces/experiment-service';
import type { WorkbenchAsset, WorkbenchComparisonService, WorkbenchCreatedExperiment, WorkbenchExperiment, WorkbenchExperimentDraft, WorkbenchService,
  WorkbenchSession, WorkbenchTask } from '../interfaces/workbench-evaluation-service';
import type { ExperimentEvidence } from '../interfaces/internal/experiments';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';
import { evaluateWithSettings, getExperimentEvaluators } from './experiments';
import { traceJobOutput } from './evaluation-jobs';
import { workbenchCaseFieldLimit as fieldLimit, workbenchError } from '../validation/workbench-evaluation-input';
import type {
  NativeWorkbenchCase, NativeWorkbenchExperiment, WorkbenchCaseTemplate, WorkbenchRecords,
} from '../interfaces/internal/workbench-native-records';
import type { ObservationReader, WorkbenchDeviceExecution } from '../interfaces/internal/workbench-native';

export const workbenchNativeIds = {
  session: 'wb-native-session-', experiment: 'wb-native-exp-', repair: 'wb-native-repair-',
  dataset: 'wb-native-dataset-', execution: 'wb-native-execution-', watchTrace: '',
} as const;

const now = () => new Date().toISOString();
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const op = (scope: string, key: string, input: unknown) => ({ key: hash([scope, key]), digest: hash(input) });
const caseLimit = 100;
const triggerTarget = 'model-trigger';
const triggerEvaluator = { key: 'preset-skill-trigger', version: '1.0.0' } as const;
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

type BaseMethods = 'listSessions' | 'createSession' | 'getSession' | 'bindSession' | 'attachWorkspaceSkill' | 'linkWorkspaceSession' |
  'registerWorkspaceTask' | 'changeSessionView' | 'getDataset' | 'getSkillVersion' | 'reportExperiment' | 'experimentCases' |
  'startExperiment' | 'cancelExperiment' | 'copyExperiment' | 'listExperiments' | 'createExperiment' | 'stopWatch' |
  'renameExperiment' | 'appendCases' | 'rescan' | 'retryResult' | 'deleteExperiment' | 'listPendingCancellations';

function status(record: NativeWorkbenchExperiment): ExperimentState {
  if (record.cancelled) return 'cancelled';
  if (!record.runId) return 'draft';
  if (record.cases.some(item => item.state === 'pending')) return 'running';
  return record.cases.some(item => item.state === 'completed') ? 'completed' : 'failed';
}
function view(record: NativeWorkbenchExperiment): WorkbenchExperiment {
  return { id: record.id, name: record.name, preset: record.draft.preset, status: status(record),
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

function report(record: NativeWorkbenchExperiment): ExperimentReport {
  const state = status(record);
  const common = { dataset: record.dataset, evaluators: record.evaluators };
  const comparison = skillComparison(record);
  return {
    experiment: { id: record.id, name: record.name, state, createdAt: record.createdAt, plan: record.runtime || record.trigger
      ? { ...common, mode: 'execute_then_score', executionTarget: record.runtime?.key ?? triggerTarget }
      : { ...common, mode: 'score_only', evidence: record.cases.flatMap(item => item.selection ? [item.selection] : []) } },
    ...(record.runId && state !== 'draft' && { job: { id: record.runId, state,
      completedCases: record.cases.filter(item => item.state !== 'pending').length, totalCases: record.cases.length } }),
    results: record.cases.flatMap(item => item.results.map(result => ({ ...result, traceId: item.selection?.traceId ?? item.runtimeTraceId }))),
    ...(comparison && { skillComparison: comparison }),
  };
}

const resultId = (caseId: string, ref: EvaluatorRef) => hash([caseId, ref]);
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
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators & { list(context: WorkspaceContext): Promise<readonly EvaluatorDescriptor[]> };
  observation: ObservationReader;
  evidence: ExperimentEvidence;
  reporter: ErrorReporter;
  runtime?: AgentTaskRuntime;
  device?: WorkbenchDeviceExecution;
  triggerActivity?: {
    selectConfiguration(context: WorkspaceContext, configId?: string): Promise<string>;
    detect(context: WorkspaceContext, input: { configId: string; name: string; description: string; query: string; timeoutMs: number }): Promise<boolean>;
    listConfigurations(context: WorkspaceContext): Promise<readonly string[]>;
  };
}) {
  const { records, catalog, datasets, evaluators, observation, evidence, reporter, runtime, device, triggerActivity } = options;

  async function assetFiles(context: CallContext, asset: WorkbenchAsset) {
    if (asset.sessionId) {
      const session = await records.getSession(workspace(context), asset.sessionId);
      if (session.skillName !== asset.name || session.workVersion !== asset.version) {
        throw conflict('The session references a different Skill version.');
      }
      return session.files;
    }
    const skill = await catalog.getVersion(context, asset.name, asset.version, true);
    if (!skill.fileContents || !Object.keys(skill.fileContents).length) throw missing();
    return skill.fileContents;
  }

  async function resultEvaluators(context: WorkspaceContext) {
    const custom = await options.customEvaluators?.list(context) ?? [];
    return [...evaluators.list(), ...custom].filter(item => !item.required.includes('trajectory'));
  }

  async function chooseEvaluators(context: WorkspaceContext, input?: readonly EvaluatorRef[]) {
    const available = await resultEvaluators(context);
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
    if (!target) throw unsupported('Select an online OpenCode device that supports Skill version isolation.');
    if (draft.model && !target.models.includes(draft.model)) throw unsupported('The selected model is unavailable on this device.');
    if (draft.agentOptions || (draft.executionConcurrency !== undefined && draft.executionConcurrency !== 1)) {
      throw unsupported('This Workbench device supports default Agent options and one case at a time.');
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

  async function freeze(context: WorkspaceContext, draft: AppendExperimentCase, template: WorkbenchCaseTemplate, id: string) {
    const source = { traceId: draft.traceId, revision: draft.revision, spanId: draft.spanId };
    const pinned = await evidence.readOutputs(context, source, 'workbench:' + hash(source));
    const output = pinned.outputs.get(source.spanId);
    if (output == null) {
      throw workbenchError('WORKBENCH_TRACE_OUTPUT_MISSING', 'The selected Trace span does not have Agent output.');
    }
    const expectedOutput = draft.referenceOutput ?? template.expectedOutput;
    if (!expectedOutput.trim() || Buffer.byteLength(expectedOutput) > fieldLimit ||
        Buffer.byteLength(text(output)) > fieldLimit || Buffer.byteLength(template.input) > fieldLimit) {
      throw workbenchError('WORKBENCH_EVIDENCE_INVALID', 'A reference and bounded evaluation input and output are required.');
    }
    const recordedInput = (pinned.inputForSpan ? pinned.inputForSpan(source.spanId) : pinned.input) ?? '';
    return { ...template, id, expectedOutput, recordedInput, templateId: template.id, selection: { ...source, caseId: id }, output,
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
    if (draft.evaluatorConfigs || draft.evaluatorExecutionConfig) throw unsupported('Custom evaluator options are unavailable for this result evaluator.');
    if (draft.preset === 'skill-ab') return createComparison(context, asset, draft, key);
    const files = await assetFiles(context, asset);
    if (!draft.dataset) throw workbenchError('WORKBENCH_REFERENCE_DATASET_REQUIRED', 'Select a reference dataset when scoring workbench cases.');
    const dataset = await readDataset(context, draft.dataset);
    const selected = draft.traceSource === 'existing' ? draft.evidence.map(row => row.caseId) : draft.caseIds;
    if (new Set(selected).size !== selected.length || selected.length < 1 || selected.length > caseLimit ||
        (draft.traceSource === 'existing' && draft.caseIds && (draft.caseIds.length !== selected.length ||
          draft.caseIds.some(id => !selected.includes(id))))) throw workbenchError('WORKBENCH_INVALID_CASES', 'Select unique cases from the pinned dataset.');
    const candidates = dataset.cases.filter(item => selected.includes(item.id));
    if (candidates.length !== selected.length || candidates.some(item => !item.expectedOutput.trim() ||
        Buffer.byteLength(item.expectedOutput) > fieldLimit || Buffer.byteLength(item.input) > fieldLimit)) {
      throw workbenchError('WORKBENCH_INVALID_CASES', 'Selected cases require a bounded input and reference answer.');
    }
    const templates = candidates.map(({ id, input, expectedOutput }) => ({ id, input, expectedOutput }));
    const { id, revision, digest } = dataset;
    const record: NativeWorkbenchExperiment = {
      id: workbenchNativeIds.experiment + randomUUID(), name: draft.name || asset.name,
      draft, asset, dataset: { id, revision, digest }, templates,
      ...(draft.preset === 'trigger' ? { evaluators: [triggerEvaluator] } : await chooseEvaluators(context, draft.evaluators)), createdAt: now(),
      cases: [],
    };
    if (draft.preset === 'trigger') {
      if (!triggerActivity || draft.executionTarget !== triggerTarget || !draft.model || draft.agentOptions) {
        throw unsupported('Select the configured model trigger execution target.');
      }
      if (draft.evaluators?.some(ref => ref.key !== triggerEvaluator.key || ref.version !== triggerEvaluator.version) ||
        candidates.some(item => typeof item.values.should_trigger !== 'boolean') ||
        !candidates.some(item => item.values.should_trigger === true) || !candidates.some(item => item.values.should_trigger === false)) {
        throw workbenchError('WORKBENCH_INVALID_CASES', 'Select positive and negative trigger cases and the Skill trigger evaluator.');
      }
      const content = files['SKILL.md'];
      const description = /^description:\s*(.+)$/m.exec(content)?.[1]?.trim() ?? content.trim().slice(0, 4000);
      const configId = await triggerActivity.selectConfiguration(context, draft.model);
      record.trigger = { configId, description, timeoutMs: (draft.agentTimeoutSeconds ?? 30) * 1000 };
      record.cases = candidates.map(item => ({ id: item.id, input: item.input,
        expectedOutput: item.values.should_trigger ? 'trigger' : 'skip', templateId: item.id, state: 'pending', results: [] }));
      return record;
    }
    if (draft.traceSource === 'existing') {
      const cases = [];
      for (const selection of draft.evidence) {
        cases.push(await freeze(context, selection, matchTemplate(record, selection.caseId), selection.caseId));
      }
      record.cases = cases;
      if (draft.watchMode) {
        if (asset.version < 1) throw workbenchError('WORKBENCH_WATCH_VERSION_REQUIRED', 'Watch Mode requires a published Skill version.');
        record.watch = { since: now(), cursor: '', dueAt: now() };
      }
    } else {
      const execution = await skillExecution(context, draft);
      validateSkillFiles(asset.name, asset.version, files);
      record.runtime = { ...execution, files };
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

  async function score(context: WorkspaceContext, record: NativeWorkbenchExperiment, item: NativeWorkbenchCase): Promise<NativeWorkbenchCase> {
    const { retryEvaluator, ...savedCase } = item;
    const selected = retryEvaluator ? [retryEvaluator] : record.evaluators;
    let output = item.output;
    let runtimeTraceId = item.runtimeTraceId;
    function finish(updated: EvaluatorResult[]): NativeWorkbenchCase {
      const available = [...updated, ...item.results];
      const results = retryEvaluator ? record.evaluators.flatMap(ref =>
        available.find(row => row.evaluator.key === ref.key && row.evaluator.version === ref.version) ?? []) : updated;
      return { ...savedCase, output, runtimeTraceId, results, state: results.some(row => row.status === 'scored') ? 'completed' : 'failed' };
    }
    try {
      if (record.trigger) {
        if (!retryEvaluator && !triggerActivity) throw unsupported('The configured trigger execution target is unavailable.');
        const triggered = retryEvaluator ? item.output === 'trigger'
          : await triggerActivity!.detect(context, { ...record.trigger, name: record.asset.name, query: item.input });
        output = triggered ? 'trigger' : 'skip';
        const analyzer = evaluators.get({ key: 'skill-trigger-analyzer', version: triggerEvaluator.version });
        if (!analyzer) throw unsupported('The registered Skill trigger evaluator is unavailable.');
        const assessed = await analyzer.evaluate(context, { caseId: item.id, skillTrigger: {
          skillName: record.asset.name, expected: item.expectedOutput === 'trigger', decision: { triggered },
        } }, noTrajectory);
        const result = { ...assessed, evaluator: triggerEvaluator };
        return { ...savedCase, output, results: [result], state: 'completed' };
      }
      if (record.runtime && output === undefined) {
        const execution = record.runtime;
        const files = 'files' in execution ? execution.files : item.comparisonSide && execution.comparisonFiles[item.comparisonSide];
        const skillVersion = item.comparisonSide ? item.comparisonVersion : record.asset.version;
        if (skillVersion !== undefined && !files) {
          throw workbenchError('WORKBENCH_SKILL_SNAPSHOT_REQUIRED', 'No Skill snapshot was pinned for this comparison group.');
        }
        let run: AgentRuntimeOutput;
        if (execution.deviceSelection && device) {
          run = await device.execute(context, { runId: record.runId!, caseId: hash([item.id, item.executionAttempt]), prompt: item.input,
            timeoutMs: execution.timeoutMs, deviceSelection: execution.deviceSelection,
            skillExecution: { skill: files && skillVersion !== undefined ? { name: record.asset.name, version: skillVersion, files } : null },
          });
        } else if (!execution.deviceSelection && runtime && execution.key === runtime.key && execution.version === runtime.version && files) {
          run = await runtime.run(context, { agentKey: runtime.key, timeoutMs: execution.timeoutMs,
            prompt: 'Follow the Skill files in this fixed snapshot when answering the selected case.\n' +
              JSON.stringify({ files, input: item.input }) });
        } else {
          throw workbenchError('WORKBENCH_RUNTIME_UNAVAILABLE', 'The pinned Workbench runtime is unavailable.', 'unavailable');
        }
        if (!run.text || Buffer.byteLength(run.text) > fieldLimit) {
          throw workbenchError('WORKBENCH_RUNTIME_OUTPUT_INVALID', 'The selected runtime did not return a bounded Agent response.');
        }
        output = run.text;
        runtimeTraceId = run.traceId;
      }
      const results: EvaluatorResult[] = [];
      const traceId = item.selection?.traceId ?? runtimeTraceId;
      const scorers = getExperimentEvaluators(evaluators, selected, false, record.customEvaluatorSnapshots, options.customEvaluators);
      const needsTrace = scorers.some(evaluator => evaluator.readsOptionalTrajectory);
      const frozen = traceId && needsTrace && evidence.readTrajectory
        ? await evidence.readTrajectory(context, traceId, item.artifact, 'workbench-score:' + hash([record.id, item.id, traceId])) : undefined;
      for (const evaluator of scorers) {
        context.signal?.throwIfAborted();
        const custom = evaluator.source === 'custom';
        results.push(await evaluateWithSettings(context, evaluator, { caseId: item.id, taskInput: custom ? item.recordedInput ?? item.input : item.input,
          datasetInput: item.input, output, reference: item.expectedOutput, trajectory: frozen?.trajectory }, frozen?.reader ?? noTrajectory,
        custom ? { key: evaluator.key, version: evaluator.version } : undefined));
      }
      return finish(results);
    } catch (error) {
      context.signal?.throwIfAborted();
      const detail = reporter.capture(error, { module: 'evaluation-workbench', requestId: context.requestId, jobId: record.id }).response;
      const results = selected.map(evaluator => ({ caseId: item.id, evaluator, status: 'unscored' as const,
        reason: detail.message + ' · ' + detail.code + (detail.error_id ? ' · ' + detail.error_id : '') }));
      return finish(results);
    }
  }

  const implementation: Pick<WorkbenchService, BaseMethods> & WorkbenchComparisonService = {
    async listSessions(context) {
      return (await records.listSessions(workspace(context))).map(({ id, title, skillName, workVersion, source, stage, updatedAt, diagnosisId }) =>
        ({ id, title, skillName, workVersion, source, stage, updatedAt, diagnosisId }));
    },
    createSession(context, title) {
      return records.createSession(workspace(context), {
        id: workbenchNativeIds.session + randomUUID(), title, skillName: null, workVersion: null,
        source: null, stage: 'empty', activeView: 'detail', updatedAt: now(), files: {}, messages: [], tasks: [],
      });
    },
    async getSession(context, id) {
      const ctx = workspace(context);
      const session = await records.getSession(ctx, id);
      if (!session.skillName || session.workVersion === null) return session;
      const related = (await records.listExperiments(ctx, { name: session.skillName, version: session.workVersion }))
        .filter(record => record.asset.sessionId === id);
      const tasks: WorkbenchTask[] = related.map(record => ({ id: record.id, type: 'experiment', status: status(record),
        skillName: record.asset.name, version: record.asset.version, resultId: record.id,
        createdAt: record.createdAt, updatedAt: record.createdAt }));
      const stage = tasks.some(task => task.status === 'running') ? 'busy' : session.stage;
      return { ...session, tasks: [...session.tasks, ...tasks], stage };
    },
    async bindSession(context, id, name, version) {
      const files = await assetFiles(context, { name, version });
      return implementation.attachWorkspaceSkill(context, id, { name, version, source: 'management', files });
    },
    attachWorkspaceSkill(context, id, attachment) {
      return records.updateSession(workspace(context), id, session => {
        const linked = session.skillName === attachment.name && session.workVersion === attachment.version &&
          hash(session.files) === hash(attachment.files);
        if (session.diagnosisId && !linked) throw conflict('A diagnosis session uses its recorded Skill version.');
        const result: WorkbenchSession = { ...session, skillName: attachment.name, workVersion: attachment.version, files: attachment.files,
          stage: 'ready', source: attachment.source, updatedAt: now(),
          ...(linked ? {} : { optSessionId: undefined }) };
        return { session: result, result };
      });
    },
    linkWorkspaceSession(context, id, kind, relatedId) {
      return records.updateSession(workspace(context), id, session => {
        const field = kind === 'generator' ? 'generatorSessionId' : 'optSessionId';
        if (session[field] && session[field] !== relatedId) throw conflict('A different workspace session is already linked.');
        const result = { ...session, [field]: relatedId, updatedAt: now() };
        return { session: result, result };
      });
    },
    registerWorkspaceTask(context, id, type, targetRef, expected) {
      return records.updateSession<Awaited<ReturnType<WorkbenchService['registerWorkspaceTask']>>>(workspace(context), id, session => {
        if (!session.skillName || session.workVersion === null || expected?.skillName !== undefined && expected.skillName !== session.skillName ||
            expected?.version !== undefined && expected.version !== session.workVersion) {
          throw conflict('The task does not match the current Skill.');
        }
        const current = session.tasks.find(task => task.type === type && task.targetRef === targetRef && task.skillName === session.skillName &&
          task.version === session.workVersion && ['pending', 'running'].includes(task.status));
        if (current) return { session, result: { task: current, reused: true, blocked: false } };
        if (session.tasks.length >= 64) throw conflict('The workbench task registry is full.');
        const task: WorkbenchTask = { id: 'wb-native-task-' + randomUUID(), type, status: 'pending',
          skillName: session.skillName, version: session.workVersion, targetRef, createdAt: now(), updatedAt: now() };
        return { session: { ...session, tasks: [...session.tasks, task], updatedAt: now() },
          result: { task, reused: false, blocked: false } };
      });
    },
    changeSessionView(context, id, activeView) {
      return records.updateSession(workspace(context), id, session => {
        const result = { ...session, activeView, updatedAt: now() };
        return { session: result, result };
      });
    },
    getDataset: (context, id, revision) => datasets.get(workspace(context), id, revision),
    getSkillVersion: (context, name, version, includeFiles) => catalog.getVersion(context, name, version, includeFiles),
    async listExperiments(context, asset, reuseFromId) {
      const ctx = workspace(context);
      const [skill, rows, available, reuse, triggerModels, deviceTargets] = await Promise.all([catalog.getSkill(context, asset.name),
        records.listExperiments(ctx, asset), datasets.list(ctx, { limit: 100 }),
        reuseFromId ? records.getExperiment(ctx, reuseFromId) : undefined, triggerActivity?.listConfigurations(ctx) ?? [], device?.targets(ctx) ?? []]);
      if (reuse && (reuse.asset.name !== asset.name || reuse.asset.version !== asset.version)) throw conflict('The experiment uses another Skill version.');
      return {
        experiments: rows.map(view), reusableDraft: reuse?.draft, versions: skill.versions.map(item => item.version),
        evaluatorOptionsSupported: false,
        datasets: available.items.filter(item => item.datasetKind === 'ideal_output')
          .map(({ id, revision, digest, name, caseCount, tags }) => ({ id, revision, digest, name, caseCount,
            eligiblePresets: tags.includes('skill-trigger') ? ['trigger'] : ['use-case', 'skill-ab'] })),
        evaluators: [...(await resultEvaluators(ctx))
          .map(({ key, version }) => ({ key, version, eligiblePresets: ['use-case', 'skill-ab'] as const })),
          ...(triggerModels.length ? [{ ...triggerEvaluator, eligiblePresets: ['trigger'] as const }] : [])],
        executionTargets: [...deviceTargets.map(({ selection, ...target }) => target),
          ...(triggerModels.length ? [{ key: triggerTarget, version: '1', platform: 'model', models: triggerModels,
            supportsSkillSnapshot: true, supportsTriggerRouting: true }] : [])],
      };
    },
    async createExperiment(context, asset, draft, key) {
      const ctx = workspace(context);
      const operation = op('create', key, [asset, draft]);
      const saved = await records.operation<NativeWorkbenchExperiment>(ctx, operation);
      return receipt(saved ?? await records.createExperiment(ctx, await createRecord(ctx, asset, draft, operation.key), operation));
    },
    async reportExperiment(context, id) { return report(await records.getExperiment(workspace(context), id)); },
    async experimentCases(context, id, caseId, page) {
      const record = await records.getExperiment(workspace(context), id);
      const matching = record.cases.filter(item => !caseId || item.id === caseId);
      if (caseId && matching.length === 0) throw missing();
      const { rows: selected, pagination } = selectExperimentCasePage(matching, caseId ? undefined : page);
      return { id, name: record.name, watchMode: Boolean(record.watch), ...pagination, cases: selected.map(item => ({
        id: item.id, input: item.input, expectedOutput: item.expectedOutput,
        actualOutput: item.output === undefined ? undefined : text(item.output), traceId: item.selection?.traceId ?? item.runtimeTraceId,
        state: item.state === 'pending' ? 'queued' : item.state,
        ...(record.dataset && item.templateId && { datasetCaseId: item.templateId }),
        ...(item.comparisonSide && { comparisonSide: item.comparisonSide, comparisonVersion: item.comparisonVersion,
          comparisonCaseId: item.templateId }),
      })), results: selected.flatMap(item => item.results.map(result => ({
        ...result, id: resultId(item.id, result.evaluator), traceId: item.selection?.traceId ?? item.runtimeTraceId,
        humanScore: null, humanReason: null, humanBy: null, humanAt: null,
      }))) };
    },
    startExperiment(context, id, key) {
      return records.changeExperiment(workspace(context), id, op(id + ':start', key, null), record => {
        if (record.runId || record.cancelled) throw conflict('The experiment was already started.');
        const runId = record.runtime?.deviceSelection ? record.id : randomUUID();
        return { experiment: { ...record, runId, ...(record.watch && { watch: { ...record.watch, since: now() } }) }, result: { id: runId } };
      });
    },
    cancelExperiment(context, id) {
      return records.changeExperiment(workspace(context), id, undefined, record => {
        const experiment: NativeWorkbenchExperiment = { ...record, cancelled: true, watch: undefined,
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
      const nextId = workbenchNativeIds.experiment + randomUUID();
      const record = await records.createExperiment(ctx, { ...source, id: nextId,
        createdAt: now(), runId: source.runtime?.deviceSelection ? nextId : randomUUID(), cancelled: false, watch: undefined,
        cases: source.cases.map(item => ({ ...item, output: source.runtime ? undefined : item.output, runtimeTraceId: undefined, results: [], state: 'pending' })),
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
    retryResult(context, id, outputId, key) {
      return records.changeExperiment(workspace(context), id, op(id + ':retry', key, outputId), record => {
        if (!record.runId || record.cancelled) throw conflict('The experiment cannot accept a score retry.');
        const selected = record.cases.find(item => item.results.some(row => resultId(item.id, row.evaluator) === outputId));
        if (!selected) throw missing();
        if (selected.state === 'pending') throw conflict('Wait for the pending case evaluation to finish.');
        if ((record.runtime || record.trigger) && selected.output === undefined) throw conflict('The case has no saved Agent output to rescore.');
        const target = selected.results.find(row => resultId(selected.id, row.evaluator) === outputId)!;
        return { experiment: { ...record, cases: record.cases.map(item => item === selected
          ? { ...item, retryEvaluator: target.evaluator, state: 'pending', results: item.results.filter(row => row !== target) } : item) },
        result: { id: outputId, state: 'queued' } };
      });
    },
    retryComparisonCase(context, id, caseId, key) {
      return records.changeExperiment(workspace(context), id, op(id + ':retry-case', key, caseId), record => {
        if (!record.runId || record.cancelled || record.cases.some(item => item.state === 'pending')) {
          throw conflict('Wait for the current comparison to finish before rerunning a group.');
        }
        const target = record.cases.find(item => item.id === caseId && item.comparisonSide);
        if (!target) throw missing();
        return { experiment: { ...record, cases: record.cases.map(item => item.id === target.id
          ? { ...item, executionAttempt: randomUUID(), output: undefined, runtimeTraceId: undefined, state: 'pending', results: [] } : item) },
        result: { id: randomUUID(), state: 'queued' } };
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
        const pending = record.cases.find(item => item.state === 'pending');
        if (pending) {
          const result = await score(owner, record, pending);
          if (!signal.aborted) await records.finish(context, claim, current => current.cancelled || current.deleted ? current : {
            ...current, cases: current.cases.map(item => item.id === pending.id && item.state === 'pending' ? result : item),
          });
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
