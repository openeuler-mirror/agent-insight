import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { DatasetService } from '../interfaces/dataset-service';
import type { EvaluationConfigurationService } from '../interfaces/evaluation-configuration-service';
import type { ClaimedEvaluationTask, EvaluationTaskRecord, EvaluationTaskRecords } from './evaluation-task-records';
import type { EvaluatorRegistry } from '../interfaces/evaluation-service';
import type { ExperimentExecutor } from '../interfaces/experiment-service';
import type { GrayscaleTaskDraft, GrayscaleTaskService, WorkbenchExecutionDetails } from '../interfaces/grayscale-task-service';
import type { WorkbenchService, WorkbenchExecutionCommand } from '../interfaces/workbench-evaluation-service';
import { evaluationOperationKey, requestError } from '../validation/evaluation-request-input';
import { traceJobOutput } from './evaluation-jobs';
import { evaluateExperimentCase, getExperimentEvaluators } from './experiments';
import { workbenchNativeIds } from './workbench-native';

type Side = 'a' | 'b';
type States = WorkbenchExecutionDetails['caseStatesJson'];
type State = NonNullable<States[string][Side]>;
type GrayscaleCase = { id: string; input: string; expected: string; trace?: { id: string; side: Side; output: string } };
type SkillFiles = Readonly<Record<string, string>>;
type Action = { caseId: string; side: Side; reexecute: boolean; score: boolean };
type TaskView = { states: States; actions: readonly Action[]; evaluating: boolean };
export interface GrayscaleTaskDefinition {
  id: string;
  createdAt: string;
  taskName: string;
  taskDescription?: string;
  draft: GrayscaleTaskDraft;
  files: Partial<Record<Side, SkillFiles>>;
  cases: readonly GrayscaleCase[];
  runtimeKey?: string;
}

export interface GrayscaleTaskRepository {
  previous(context: WorkspaceContext, key: string, digest: string): Promise<GrayscaleTaskDefinition | undefined>;
  get(context: WorkspaceContext, id: string): Promise<GrayscaleTaskDefinition | undefined>;
  list(context: WorkspaceContext): Promise<GrayscaleTaskDefinition[]>;
  create(context: WorkspaceContext, task: GrayscaleTaskDefinition, key: string, digest: string): Promise<GrayscaleTaskDefinition>;
  rename(context: WorkspaceContext, id: string, name: string, description?: string): Promise<GrayscaleTaskDefinition | undefined>;
}

interface Dependencies {
  records: GrayscaleTaskRepository;
  tasks: EvaluationTaskRecords;
  datasets: Pick<DatasetService, 'get'>;
  configs: Pick<EvaluationConfigurationService, 'list'>;
  readTrace: ObservationService['getTraceDetail'];
  readSkillFiles(context: WorkspaceContext, name: string, version: number): Promise<SkillFiles>;
  evaluators: EvaluatorRegistry;
  runtimes: readonly ExperimentExecutor[];
  reporter: ErrorReporter;
}

const kind = 'grayscale-evaluation';
const fingerprint = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const missing = () => requestError('GRAYSCALE_TASK_NOT_FOUND', 'not-found', '未找到该灰度评测任务。');
const invalid = () => requestError('GRAYSCALE_TASK_INVALID', 'invalid-input', '灰度评测任务内容无效。');
const conflict = () => requestError('GRAYSCALE_TASK_CONFLICT', 'conflict', '灰度任务状态已变化或所选用例缺少执行输出。');
const unavailable = () => requestError('EXPERIMENT_RUNTIME_UNAVAILABLE', 'unavailable', '所选灰度执行器未配置。');
const active = (row: EvaluationTaskRecord | undefined) => row?.state === 'queued' || row?.state === 'running';

function workspace(context: CallContext): WorkspaceContext {
  if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
    throw requestError('PROJECT_FORBIDDEN', 'forbidden', '缺少工作区访问凭据。');
  }
  return { ...context, workspaceId: context.workspaceId };
}

function initial(task: GrayscaleTaskDefinition): States {
  return Object.fromEntries(task.cases.map(item => {
    const states: Partial<Record<Side, State>> = {
      ...(task.draft.versionA !== null && { a: { status: 'pending' } }), b: { status: 'pending' },
    };
    if (item.trace) states[item.trace.side] = { status: 'executed', runIndex: 1, output: item.trace.output, traceIds: [item.trace.id] };
    return [item.id, states];
  }));
}

function asStates(task: GrayscaleTaskDefinition, row?: EvaluationTaskRecord) {
  if (row?.state === 'succeeded') return row.result as States;
  return row ? (row.view as TaskView).states : initial(task);
}

function present(task: GrayscaleTaskDefinition, row?: EvaluationTaskRecord): WorkbenchExecutionDetails & { error?: ApiError } {
  let states = asStates(task, row);
  const inProgress = active(row);
  const view = row?.view as TaskView | undefined;
  if (inProgress && view) {
    states = structuredClone(states);
    for (const { caseId, side } of view.actions) {
      (states as Record<string, Partial<Record<Side, State>>>)[caseId][side] = { ...states[caseId][side], status: 'running' };
    }
  }
  return {
    kind: 'grayscale', id: task.id, taskName: task.taskName, skillName: task.draft.skillName,
    skillVersion: task.draft.versionB, createdAt: task.createdAt,
    activeRun: inProgress ? { runId: row!.id, status: view?.evaluating ? 'evaluating' : 'running' } : null,
    configJson: { taskDescription: task.taskDescription, sourceMode: task.draft.source.kind,
      inputs: task.cases.map(item => ({ id: item.id, label: item.input })) }, caseStatesJson: states,
    ...(row?.error && { error: row.error }),
  };
}

export function createGrayscaleTasks({ records, tasks, datasets, configs, readTrace, readSkillFiles, evaluators, runtimes, reporter }: Dependencies) {
  const runtimesByKey = new Map(runtimes.map(runtime => [runtime.key + '@' + runtime.version, runtime]));
  const recent = async (context: WorkspaceContext, id: string) => (await tasks.list(context, kind, id, 1))[0];
  async function get(context: WorkspaceContext, id: string) {
    const row = await records.get(context, id);
    if (!row) throw missing();
    return row;
  }

  async function prepare(context: WorkspaceContext, draft: GrayscaleTaskDraft): Promise<GrayscaleTaskDefinition> {
    if (draft.versionA === draft.versionB || !draft.evaluators.length || draft.evaluators.length > 12 ||
        new Set(draft.evaluators.map(row => JSON.stringify(row))).size !== draft.evaluators.length) throw invalid();
    getExperimentEvaluators(evaluators, draft.evaluators);
    const files: Partial<Record<Side, SkillFiles>> = { b: await readSkillFiles(context, draft.skillName, draft.versionB) };
    if (draft.versionA !== null) files.a = await readSkillFiles(context, draft.skillName, draft.versionA);
    if (Object.values(files).some(snapshot => !snapshot['SKILL.md'] || Buffer.byteLength(JSON.stringify(snapshot)) > 16 * 1024)) throw invalid();
    let cases: GrayscaleCase[];
    let runtimeKey: string | undefined;
    if (draft.source.kind === 'dataset') {
      const { source } = draft;
      const data = await datasets.get(context, source.dataset.id, source.dataset.revision);
      if (data.digest !== source.dataset.digest) throw conflict();
      const runtime = runtimes.find(item => item.key === source.executionTarget);
      if (!runtime) throw unavailable();
      runtimeKey = runtime.key + '@' + runtime.version;
      cases = data.cases.map(item => ({ id: item.id, input: item.input, expected: item.expectedOutput }));
    } else {
      cases = [];
      const { items: references } = await configs.list(context);
      for (const entry of draft.source.traces) {
        const trace = await readTrace(context, entry.traceId);
        if (trace.revision !== entry.revision || trace.indexing) throw conflict();
        const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
        const raw = root?.attributes.query ?? root?.attributes.input ?? trace.spans.find(span => span.attributes.role === 'user')?.attributes.content;
        const output = traceJobOutput(trace.spans, trace.rootSpanId);
        if (typeof raw !== 'string' || !raw.trim() || output === undefined) throw invalid();
        const versions = new Set(trace.spans.flatMap(({ attributes }) => {
          if ((attributes['skill.name'] ?? attributes.skill) !== draft.skillName) return [];
          return [Number(String(attributes['skill.version'] ?? attributes.skillVersion).replace(/^v/u, ''))];
        }));
        const known = draft.versionA !== null && versions.has(draft.versionA) && !versions.has(draft.versionB) ? 'a' :
          versions.has(draft.versionB) && (draft.versionA === null || !versions.has(draft.versionA)) ? 'b' : undefined;
        if (!known) throw requestError('GRAYSCALE_TRACE_VERSION_REQUIRED', 'conflict', '选择的 Trace 缺少可核对的 Skill 版本。');
        const version = known === 'a' ? draft.versionA : draft.versionB;
        const reference = references.find(item => item.datasetType !== 'routing' && item.skill === draft.skillName &&
          (item.skillVersion == null || item.skillVersion === version) && item.query?.trim() === raw.trim());
        cases.push({ id: entry.traceId, input: raw, expected: reference?.standardAnswer ?? '',
          trace: { id: trace.traceId, side: known, output: typeof output === 'string' ? output : JSON.stringify(output) } });
      }
    }
    if (!cases.length || cases.length > 100 || Buffer.byteLength(JSON.stringify(cases)) > 4 * 1024 * 1024 ||
        cases.some(item => Buffer.byteLength(item.input) > 4 * 1024)) throw invalid();
    return { draft, files, cases, runtimeKey, id: workbenchNativeIds.execution + randomUUID(),
      createdAt: new Date().toISOString(), taskName: draft.taskName, taskDescription: draft.taskDescription };
  }

  function select(task: GrayscaleTaskDefinition, states: States, command: Exclude<WorkbenchExecutionCommand, { action: 'abort' }>) {
    const result: Action[] = [];
    const sides: readonly Side[] = task.draft.versionA === null ? ['b'] : ['a', 'b'];
    if ('caseId' in command) {
      const existing = states[command.caseId]?.[command.side];
      if (!existing || existing.runIndex !== command.runIndex || !sides.includes(command.side)) throw conflict();
      const reexecute = command.action === 'retry-execution';
      if (reexecute ? !task.runtimeKey : !existing.output) throw conflict();
      result.push({ caseId: command.caseId, side: command.side, reexecute, score: !reexecute || task.draft.autoEval });
    } else {
      const reexecute = command.action === 'start';
      if (reexecute && !task.runtimeKey) throw conflict();
      for (const caseId of new Set(command.caseIds)) {
        if (!Object.hasOwn(states, caseId)) throw invalid();
        for (const side of sides) {
          if (reexecute || states[caseId][side]?.output) result.push({ caseId, side, reexecute, score: !reexecute || task.draft.autoEval });
        }
      }
    }
    if (!result.length) throw conflict();
    return result;
  }

  const service: GrayscaleTaskService & Pick<WorkbenchService, 'executionDetails' | 'execute' | 'updateExecution'> = {
    async createGrayscaleTask(input, draft, key) {
      const context = workspace(input);
      const operationKey = evaluationOperationKey(key);
      const hash = fingerprint(draft);
      const prior = await records.previous(context, operationKey, hash);
      const record = prior ?? await records.create(context, await prepare(context, draft), operationKey, hash);
      return present(record, await recent(context, record.id));
    },
    async listGrayscaleTasks(input) {
      const context = workspace(input);
      return Promise.all((await records.list(context)).map(async item => {
        const { caseStatesJson: _states, ...summary } = present(item, await recent(context, item.id));
        return summary;
      }));
    },
    async executionDetails(input, id) {
      const context = workspace(input);
      return present(await get(context, id), await recent(context, id));
    },
    async updateExecution(input, id, name, description) {
      const context = workspace(input);
      const record = await records.rename(context, id, name, description);
      if (!record) throw missing();
      return present(record, await recent(context, id));
    },
    async execute(input, id, command, key) {
      const context = workspace(input);
      const definition = await get(context, id);
      const serialKey = kind + ':' + id;
      const operationKey = evaluationOperationKey(key);
      if (command.action === 'abort') {
        return { id: await tasks.cancelLatest(context, kind, id, serialKey, operationKey), state: 'cancelled' };
      }
      const inputHash = fingerprint([id, command]);
      const previous = await tasks.replay(context, { kind, key: operationKey, fingerprint: inputHash });
      if (previous) return { id: previous.id, state: 'running' };
      const last = await recent(context, id);
      if (active(last)) throw conflict();
      const states = asStates(definition, last);
      const actions = select(definition, states, command);
      if (actions.some(action => action.reexecute) && (!definition.runtimeKey || !runtimesByKey.has(definition.runtimeKey))) throw unavailable();
      const row = await tasks.enqueue(context, { id: 'grayscale-run-' + randomUUID(), kind, scopeKey: id, serialKey,
        previousId: last?.id ?? null, key: operationKey, fingerprint: inputHash,
        input: { id }, view: { states, actions, evaluating: actions.every(action => !action.reexecute) } satisfies TaskView });
      return { id: row.id, state: 'running' };
    },
  };

  return { service, handlers: { [kind]: async (worker: WorkspaceContext, row: ClaimedEvaluationTask): Promise<States> => {
    const owner = { ...worker, principalId: row.ownerId };
    const task = await get(owner, row.scopeKey);
    const { states, actions } = row.view as TaskView;
    const result = structuredClone(states) as Record<string, Partial<Record<Side, State>>>;
    const scorers = getExperimentEvaluators(evaluators, task.draft.evaluators);
    for (const action of actions) {
      worker.signal?.throwIfAborted();
      const item = task.cases.find(candidate => candidate.id === action.caseId)!;
      const prior = states[item.id][action.side];
      let output = action.reexecute ? undefined : prior?.output;
      let traceIds = action.reexecute ? undefined : prior?.traceIds;
      const runIndex = action.reexecute ? 1 + (prior?.runIndex ?? 0) : prior?.runIndex ?? 1;
      try {
        if (action.reexecute) {
          const runtime = task.runtimeKey ? runtimesByKey.get(task.runtimeKey) : undefined;
          if (!runtime) throw unavailable();
          const execution = await runtime.executeCase(worker, { runId: row.id, caseId: item.id + ':' + action.side,
            prompt: 'Answer the request using the provided fixed Skill snapshot.\n' + JSON.stringify({ files: task.files[action.side], input: item.input }),
            timeoutMs: 120_000 });
          output = execution.text;
          traceIds = execution.traceId ? [execution.traceId] : undefined;
        }
        if (!output || Buffer.byteLength(output) > 32 * 1024) throw requestError('GRAYSCALE_OUTPUT_INVALID', 'invalid-content', '灰度执行缺少有效输出。');
        if (!action.score) {
          result[item.id][action.side] = { status: 'executed', output, traceIds, runIndex };
          continue;
        }
        const scored = await evaluateExperimentCase(worker, row.id, { id: item.id, input: item.input, reference: item.expected, output }, scorers);
        const values = scored.flatMap(value => value.status === 'scored' ? [value.score] : []);
        const failure = scored.find(value => value.status === 'unscored');
        const error = failure && reporter.capture(requestError('GRAYSCALE_UNSCORED', 'invalid-content', failure.reason),
          { requestId: worker.requestId, module: kind, jobId: row.id }).response;
        result[item.id][action.side] = { status: failure ? 'fail' : 'pass', output, traceIds, runIndex,
          ...(values.length && { score: values.reduce((a, b) => a + b, 0) / values.length }), ...(error && { error }) };
      } catch (error) {
        worker.signal?.throwIfAborted();
        const { response } = reporter.capture(error, { requestId: worker.requestId, module: kind, jobId: row.id });
        result[item.id][action.side] = { status: 'fail', output, traceIds, runIndex, error: response };
      }
    }
    return result;
  } } };
}
