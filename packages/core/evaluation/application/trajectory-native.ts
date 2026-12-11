import { selectExperimentCasePage } from './experiment-case-page';
import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservedExecution, ObservationExecutionProjection } from '../../observation/interfaces/observation-browser-service';
import type { ObservationService, ObservationSpan, ObservationTraceDetail, ObservationValue } from '../../observation/interfaces/trace-service';
import type { DatasetCase, DatasetService, DatasetVersion } from '../interfaces/dataset-service';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import type { CaseResult, ExperimentReport, ExperimentState } from '../interfaces/experiment-service';
import type { TrajectoryDraft, TrajectoryEvaluationService, TrajectoryPair, TrajectoryResult, TrajectoryRun, TrajectoryRunQuery } from '../interfaces/trajectory-evaluation-service';
import type { TrajectoryExperimentService } from '../interfaces/trajectory-experiment-service';
import type {
  StoredTrajectoryRun, TrajectoryEntry, TrajectoryKind, TrajectoryRecords,
} from '../interfaces/internal/trajectory-records';
import { invalidTrajectoryInput, trajectoryError, trajectoryResultMissing, trajectoryRunMissing } from '../validation/trajectory-evaluation-input';
import { trajectoryDatasetVersion } from './trajectory-views';
import { evaluateNativeTrajectory, taskCompletion, trajectoryQuality } from './trajectory-judge';
import type { TrajectoryJudge, TrajectoryJudgementInput } from '../interfaces/internal/trajectory-judge';
import { judgeCustomTrajectory, unavailableTrajectoryEvaluator } from './trajectory-custom-evaluators';
import type { ResolveTrajectoryEvaluator } from '../interfaces/internal/trajectory-custom-evaluators';

const experimentPrefix = 'trajectory-experiment-';
export const isNativeTrajectoryExperimentId = (id: string) => id.startsWith(experimentPrefix);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workspace = (context: CallContext): WorkspaceContext =>
  ({ ...context, workspaceId: 'workspaceId' in context ? (context as WorkspaceContext).workspaceId : context.projectId });
const active = (status: TrajectoryResult['status']) => status === 'pending' || status === 'running';
const caseState = (status: TrajectoryResult['status']): Exclude<ExperimentState, 'draft'> =>
  status === 'pending' ? 'queued' : status === 'done' ? 'completed' : status;

function bounded(value: ObservationValue | undefined, cap: number): string {
  return (value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value)).slice(0, cap);
}

function selectText(spans: readonly ObservationSpan[], fields: readonly string[], cap: number) {
  for (const span of spans) {
    for (const field of fields) {
      const text = bounded(span.attributes[field], cap);
      if (text.trim()) return text;
    }
  }
  return '';
}

type TrajectorySource = Pick<ObservationTraceDetail, 'spans' | 'rootSpanId'>;

function traceInput(trace: TrajectorySource) {
  const root = trace.spans.filter(span => span.spanId === trace.rootSpanId || !span.parentSpanId);
  return selectText(root, ['query', 'taskInput', 'input', 'input.value', 'gen_ai.prompt'], 4_000) ||
    selectText(trace.spans.filter(span => span.attributes.role === 'user'), ['content', 'input', 'input.value'], 4_000);
}

export function summarizeTrajectoryEvidence(trace: TrajectorySource, specification?: DatasetCase): TrajectoryJudgementInput {
  const chronological = trace.spans.filter(span => span.spanId !== trace.rootSpanId)
    .sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
      a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
  const positions = new Map(chronological.map((span, index) => [span.spanId, index + 1]));
  const sample = chronological.length > 80 ? [...chronological.slice(0, 50), ...chronological.slice(-30)] : chronological;
  const steps = sample.map(span => ({
    index: positions.get(span.spanId)!,
    kind: bounded(span.attributes.type ?? span.attributes.role ?? span.attributes['gen_ai.operation.name'], 64) || 'span',
    name: span.name.slice(0, 150),
    input: selectText([span], ['input', 'input.value', 'arguments'], 260) || undefined,
    output: selectText([span], ['output', 'output.value', 'content', 'result'], 260) || undefined,
    parent: span.parentSpanId,
    status: selectText([span], ['otel.status_code', 'executionStatus', 'status'], 64) || undefined,
  }));
  const outputs = [...trace.spans].reverse().filter(span => span.attributes.role === 'assistant' || span.spanId === trace.rootSpanId);
  return { caseInput: traceInput(trace) || (specification?.input ?? '').slice(0, 4_000),
    datasetInput: specification?.input.slice(0, 4_000) || undefined,
    output: selectText(outputs, ['output', 'output.value', 'content', 'finalResult'], 6_000),
    expectedOutput: specification?.expectedOutput.slice(0, 6_000) || undefined,
    referenceTrajectory: specification?.trajectory.slice(0, 6_000) || undefined,
    evaluationFocus: specification?.evaluationFocus.slice(0, 1_200) || undefined,
    steps, omittedSteps: chronological.length - sample.length };
}

function subtrace(trace: ObservationTraceDetail, spanId: string): ObservationTraceDetail {
  const root = trace.spans.find(span => span.spanId === spanId);
  if (!root) throw trajectoryError('TRAJECTORY_EXECUTION_NOT_FOUND', 'not-found', '没有找到指定执行的轨迹步骤。');
  const children = new Map<string, ObservationSpan[]>();
  for (const item of trace.spans) {
    if (!item.parentSpanId) continue;
    const current = children.get(item.parentSpanId) ?? [];
    current.push(item);
    children.set(item.parentSpanId, current);
  }
  const descendants = new Map<string, ObservationSpan>();
  const pending = [root];
  while (pending.length) {
    const item = pending.pop()!;
    if (descendants.has(item.spanId)) continue;
    descendants.set(item.spanId, item);
    for (const child of children.get(item.spanId) ?? []) pending.push(child);
  }
  return { ...trace, rootSpanId: root.spanId, spans: [...descendants.values()] };
}

function latestByCase(rows: readonly TrajectoryEntry[]) {
  const seen = new Set<string>();
  return rows.filter(({ row }) => {
    if (!row.datasetId || !row.caseId) return true;
    const group = JSON.stringify([row.datasetId, row.caseId]);
    if (seen.has(group)) return false;
    seen.add(group);
    return true;
  });
}

function summary(run: StoredTrajectoryRun, entries: readonly TrajectoryEntry[]): TrajectoryRun {
  const { watchEnabledAt: _watchSince, customEvaluators: _customEvaluators, ...metadata } = run;
  const rows = entries.map(entry => entry.row);
  const done = rows.filter(row => row.status === 'done');
  const agents = new Set(rows.flatMap(row => row.traceAgentName ? [row.traceAgentName] : []));
  const scores = done.flatMap(row => {
    const actual = [row.trajectoryScore, row.resultEvaluationScore,
      ...(row.customEvaluations ?? []).map(item => item.score)].filter((score): score is number => score != null);
    return actual.length ? [actual.reduce((a, b) => a + b, 0) / actual.length] : [];
  });
  return { ...metadata, executionAgent: agents.size === 1 ? [...agents][0] : run.watchedAgent, traceCount: rows.length,
    doneCount: done.length, runningCount: rows.filter(row => active(row.status)).length,
    failedCount: rows.filter(row => row.status === 'failed').length,
    avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null };
}

const isBuiltin = (id: string) => id === trajectoryQuality || id === taskCompletion;

function evaluatorRef(run: StoredTrajectoryRun, key: string) {
  return { key, version: run.customEvaluators?.find(item => item.id === key)?.version ?? '1.0.0' };
}

function scores(run: StoredTrajectoryRun, row: TrajectoryResult): CaseResult[] {
  return row.status === 'done' ? run.evaluatorIds.map(key => {
    const custom = row.customEvaluations?.find(item => item.evaluatorId === key);
    const score = key === trajectoryQuality ? row.trajectoryScore : key === taskCompletion ? row.resultEvaluationScore : custom?.score;
    const base = { caseId: row.id, evaluator: evaluatorRef(run, key), traceId: row.traceId ?? undefined };
    return score == null ? { ...base, status: 'unscored', reason: custom?.errorCode ?? row.diagnostic?.errorCode ?? 'TRAJECTORY_SCORE_UNAVAILABLE' }
      : { ...base, status: 'scored', score, minimum: 0, maximum: 1 };
  }) : [];
}

type Target = { taskId?: string; executionId?: string; caseId?: string };
type ObservationReader = Pick<ObservationService, 'getTraceDetail'> & {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly?: boolean }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
};

export function createNativeTrajectory(options: {
  records: TrajectoryRecords;
  observation: ObservationReader;
  executionProjection: ObservationExecutionProjection;
  resolveTasks(context: WorkspaceContext, ids: readonly string[]): Promise<ReadonlyMap<string, ObservedExecution | null>>;
  datasets: Pick<DatasetService, 'get'>;
  judge: TrajectoryJudge;
  customEvaluator?: ResolveTrajectoryEvaluator;
  customEvaluatorSkillTool?: Parameters<typeof judgeCustomTrajectory>[4];
  reporter?: ErrorReporter;
  leaseMs?: number;
}) {
  const { records, observation, executionProjection, resolveTasks, datasets, judge, reporter, leaseMs = 30_000 } = options;

  function diagnostic(error: unknown, context: WorkspaceContext, retryable?: boolean) {
    const response = reporter?.capture(error, { requestId: context.requestId, module: 'trajectory' }).response;
    const definition = error instanceof ApplicationError ? error.definition : undefined;
    return { errorCode: response?.code ?? definition?.code ?? 'TRAJECTORY_EVALUATION_FAILED',
      userMessage: response?.message ?? definition?.safeMessage ?? '轨迹评测暂时失败。',
      errorId: response?.error_id, requestId: context.requestId, retryable: retryable ?? definition?.retryable };
  }

  async function dataset(context: WorkspaceContext, ref: EvaluationAsset): Promise<DatasetVersion> {
    const value = await datasets.get(context, ref.id, ref.revision);
    if (value.digest !== ref.digest) throw trajectoryError('TRAJECTORY_DATASET_CHANGED', 'conflict', '评测集版本摘要已变化。');
    return value;
  }

  function source(runId: string, target: { taskId?: string; executionId: string; caseId?: string }, trace: ObservationTraceDetail, reference?: {
    datasetId: string; item: DatasetCase;
  }): TrajectoryEntry {
    const evidence = summarizeTrajectoryEvidence(trace, reference?.item);
    if (trace.indexing || !trace.spans.length) throw trajectoryError('TRAJECTORY_TRACE_NOT_READY', 'conflict', 'Trace 尚未完成索引。');
    if (!evidence.steps.length && !evidence.output) {
      throw trajectoryError('TRAJECTORY_EVIDENCE_REQUIRED', 'invalid-content', 'Trace 缺少可用于评测的步骤和输出。');
    }
    const now = new Date().toISOString();
    return { row: { id: randomUUID(), evaluatorRunId: runId, datasetId: reference?.datasetId, caseId: reference?.item.id ?? target.caseId,
      taskId: target.taskId, executionId: target.executionId, traceId: trace.traceId, traceAgentName: executionProjection.summarize(trace).find(execution => !execution.isSubagent)?.agentName,
      traceInput: evidence.caseInput, traceOutput: evidence.output, status: 'pending', createdAt: now, updatedAt: now },
      evidence, revision: trace.revision, spanId: trace.rootSpanId ?? trace.spans[0]?.spanId };
  }

  async function targets(context: WorkspaceContext, runId: string, input: TrajectoryDraft['input']): Promise<TrajectoryEntry[]> {
    if (input.mode === 'empty') return [];
    const selected: readonly Target[] = input.mode === 'pairs' ? input.pairs : input.taskIds.map(taskId => ({ taskId }));
    const taskIds = selected.flatMap(target => target.taskId && !executionProjection.identify(target.taskId) ? [target.taskId] : []);
    const aliases = taskIds.length ? await resolveTasks(context, taskIds) : new Map<string, ObservedExecution | null>();
    const datasetsByMode = input.mode === 'pairs' ? [await dataset(context, input.dataset)]
      : await Promise.all((input.referenceDatasets ?? []).map(ref => dataset(context, ref)));
    const rows: TrajectoryEntry[] = [];
    for (const target of selected) {
      const timestamp = new Date().toISOString();
      try {
        const alias = target.taskId ? aliases.get(target.taskId) : undefined;
        if (alias === null) throw trajectoryError('TRAJECTORY_TRACE_AMBIGUOUS', 'conflict', '存在多个匹配的任务，请改用 Trace 编号。');
        const identity = executionProjection.identify(alias?.executionId ?? target.executionId ?? target.taskId ?? '');
        if (!identity) throw trajectoryError('TRAJECTORY_TRACE_NOT_FOUND', 'not-found', '没有找到指定任务已归档的 Trace。');
        const original = await observation.getTraceDetail(context, identity.traceId);
        const trace = identity.spanId ? subtrace(original, identity.spanId) : original;
        const references = datasetsByMode.flatMap(version => version.cases.filter(item => target.caseId ? item.id === target.caseId :
          item.input.trim().replace(/\s+/gu, ' ') === traceInput(trace).trim().replace(/\s+/gu, ' ')).map(item => ({ datasetId: version.id, item })));
        if (references.length > 1) throw trajectoryError('TRAJECTORY_REFERENCE_AMBIGUOUS', 'conflict', '存在多个匹配的参考用例，请手动配对。');
        if (datasetsByMode.length && !references.length) {
          throw trajectoryError('TRAJECTORY_REFERENCE_NOT_FOUND', 'not-found', '没有找到匹配的参考用例，请手动配对。');
        }
        const executionId = identity.spanId ? identity.traceId + ':' + identity.spanId : identity.traceId;
        rows.push(source(runId, { ...target, executionId }, trace, references[0]));
      } catch (error) {
        if (!(error instanceof ApplicationError) || ['internal', 'unavailable'].includes(error.definition.category)) throw error;
        const details = diagnostic(error, context);
        rows.push({ row: { id: randomUUID(), evaluatorRunId: runId, ...target, status: 'failed',
          datasetId: input.mode === 'pairs' ? input.dataset.id : undefined,
          errorMessage: details.userMessage, diagnostic: details, createdAt: timestamp, updatedAt: timestamp } });
      }
    }
    return rows;
  }

  async function submit(context: WorkspaceContext, kind: TrajectoryKind, draft: TrajectoryDraft, key: string) {
    const evaluators = draft.evaluators.map(id => id === 'trace-quality-evaluator' ? trajectoryQuality : id);
    if (new Set(evaluators).size !== evaluators.length || !evaluators.length) throw invalidTrajectoryInput();
    const operation = 'submit:' + key;
    const digest = hash(draft);
    const prior = await records.operation(context, kind, operation, digest);
    if (prior) return prior;
    const runId = draft.evaluatorRunId ?? (kind === 'experiment' ? experimentPrefix : 'trajectory-') + randomUUID();
    const existing = draft.evaluatorRunId ? await getRun(context, kind, runId) : undefined;
    if (existing && JSON.stringify(existing.evaluatorIds) !== JSON.stringify(evaluators)) {
      throw trajectoryError('TRAJECTORY_EVALUATORS_CHANGED', 'conflict', '追加 Trace 时必须沿用原评估器。');
    }
    const customEvaluators = existing?.customEvaluators ?? await Promise.all(evaluators.filter(id => !isBuiltin(id)).map(id => {
      if (!options.customEvaluator) throw unavailableTrajectoryEvaluator();
      return options.customEvaluator(context, id);
    }));
    const rows = await targets(context, runId, draft.input);
    return records.submit(context, kind, {
      runId, taskTitle: draft.taskTitle, taskDescription: draft.taskDescription,
      skillName: draft.skillName, skillVersion: draft.skillVersion,
      taskScope: draft.skillName && draft.skillVersion !== undefined ? 'skill-case-analysis' : undefined, evaluatorIds: evaluators,
      ...(customEvaluators.length && { customEvaluators }),
      watchedAgent: draft.input.mode === 'empty' ? draft.input.watchedAgent : undefined, autoWatch: false,
      source: 'standalone', createdAt: new Date().toISOString(),
    }, rows, operation, digest, !!draft.evaluatorRunId);
  }

  async function getRun(context: WorkspaceContext, kind: TrajectoryKind, id: string) {
    const run = await records.run(context, kind, id);
    if (!run) throw trajectoryRunMissing();
    return run;
  }

  async function readRun(context: WorkspaceContext, kind: TrajectoryKind, id: string) {
    const run = await getRun(context, kind, id);
    const entries = await records.entries(context, kind, { runId: id });
    return { run, entries };
  }

  async function listRuns(context: WorkspaceContext, kind: TrajectoryKind, query: TrajectoryRunQuery) {
    const page = await records.listRuns(context, kind, query);
    const runs = await Promise.all(page.metadata.map(async item => {
      const rows = await records.entries(context, kind, { runId: item.runId });
      return summary(item, query.latestByCase ? latestByCase(rows) : rows);
    }));
    return { runs, hasMore: page.hasMore, nextOffset: page.hasMore ? (query.offset ?? 0) + (query.limit ?? 50) : null };
  }

  async function readDataset(context: WorkspaceContext, id: string, revision?: string) {
    const { run, entries } = await readRun(context, 'experiment', id);
    const current = trajectoryDatasetVersion(run, entries);
    if (!revision || revision === current.revision) return current;
    const old = await records.readDataset(context, 'experiment', id, revision);
    if (!old) throw trajectoryError('TRAJECTORY_DATASET_NOT_FOUND', 'not-found', '未找到该轨迹评测集版本。');
    return old;
  }

  async function report(context: WorkspaceContext, id: string): Promise<ExperimentReport> {
    const { run, entries } = await readRun(context, 'experiment', id);
    const state: ExperimentState = !entries.length ? 'draft' : entries.some(item => item.row.status === 'running') ? 'running'
      : entries.some(item => item.row.status === 'pending') ? 'queued' : entries.some(item => item.row.status === 'failed') ? 'failed'
      : entries.some(item => item.row.status === 'cancelled') ? 'cancelled' : 'completed';
    const version = trajectoryDatasetVersion(run, entries);
    return { experiment: { id, name: run.taskTitle, state, createdAt: run.createdAt, plan: {
      mode: 'score_only', dataset: { id: version.id, revision: version.revision, digest: version.digest },
      evaluators: run.evaluatorIds.map(key => evaluatorRef(run, key)),
      evidence: entries.flatMap(({ row, revision, spanId }) => row.traceId && revision && spanId
        ? [{ caseId: row.id, traceId: row.traceId, revision, spanId }] : []),
    } }, job: state === 'draft' ? undefined : { id, state, totalCases: entries.length,
      completedCases: entries.filter(item => !active(item.row.status)).length },
    results: entries.flatMap(({ row }) => scores(run, row)) };
  }

  const standalone: TrajectoryEvaluationService = {
    listRuns: (context, query) => listRuns(workspace(context), 'standalone', query),
    async listResults(context, query) {
      const rows = await records.entries(workspace(context), 'standalone', { ...query, limit: query.latestByCase ? 500 : query.limit });
      return { results: (query.latestByCase ? latestByCase(rows) : rows).slice(0, query.limit ?? 500).map(entry => entry.row) };
    },
    async getResult(context, id) {
      const [found] = await records.entries(workspace(context), 'standalone', { limit: 1 }, id);
      if (!found) throw trajectoryResultMissing();
      return found.row;
    },
    async submit(context, draft, key) {
      return { success: true, evaluatorRunId: await submit(workspace(context), 'standalone', draft, key) };
    },
    async setAutoWatch(context, input) {
      const ctx = workspace(context);
      const { run, entries } = await readRun(ctx, 'standalone', input.evaluatorRunId);
      const agent = run.watchedAgent ?? summary(run, entries).executionAgent;
      if (input.autoWatch && !agent) throw trajectoryError('TRAJECTORY_WATCH_AGENT_REQUIRED', 'invalid-input', '请指定唯一的 Agent 后再启用自动评测。');
      await records.watch(ctx, run.runId, agent ?? '', input.autoWatch);
      return { ...input, success: true, watchedAgent: agent ?? '' };
    },
    async deleteRun(context, id) {
      return { deletedResults: await records.deleteRun(workspace(context), 'standalone', id, false),
        deletedEvaluations: 0, deletedSkillIssues: 0 };
    },
    async deleteResult(context, selector) {
      if (!selector.resultId && !selector.taskId) throw invalidTrajectoryInput();
      return { deleted: await records.deleteEntries(workspace(context), 'standalone', selector) };
    },
    async stopOwnedRuns(context) {
      return records.cancel(workspace(context), 'standalone');
    },
  };

  const experiments: TrajectoryExperimentService & { readDataset(context: CallContext, id: string, revision?: string): Promise<DatasetVersion> } = {
    listRuns: (context, query) => listRuns(workspace(context), 'experiment', query),
    async listResults(context, query) {
      return { results: (await records.entries(workspace(context), 'experiment', query)).map(({ row }) => ({ ...row, caseId: row.id })) };
    },
    async submit(context, { experimentId, ...draft }, key) {
      return { success: true, experimentId: await submit(workspace(context), 'experiment', { ...draft, evaluatorRunId: experimentId }, key) };
    },
    readDataset: (context, id, revision) => readDataset(workspace(context), id, revision),
    report: (context, id) => report(workspace(context), id),
    async readCases(context, id, caseId, page) {
      const { run, entries } = await readRun(workspace(context), 'experiment', id);
      const matching = entries.map(({ row }) => row).filter(row => !caseId || row.id === caseId);
      if (caseId && !matching.length) throw trajectoryResultMissing();
      const { rows, pagination } = selectExperimentCasePage(matching, caseId ? undefined : page);
      return { id, name: run.taskTitle, watchMode: false, ...pagination,
        cases: rows.map(row => {
          const failure = row.status === 'failed' ? row.diagnostic : undefined;
          return { id: row.id, input: row.traceInput ?? row.taskId ?? row.executionId ?? '', actualOutput: row.traceOutput ?? undefined,
            traceId: row.traceId ?? undefined, state: caseState(row.status), ...(failure && {
              failure: { code: failure.errorCode, message: failure.userMessage, errorId: failure.errorId },
            }) };
        }),
        results: rows.flatMap(row => scores(run, row).map(score => ({ ...score, id: row.id + '-' + score.evaluator.key,
          humanScore: null, humanReason: null, humanBy: null, humanAt: null }))) };
    },
    async cancel(context, id) {
      await records.cancel(workspace(context), 'experiment', id);
      return report(workspace(context), id);
    },
    async retryCase(context, id, resultId, key) {
      return { id: await records.retry(workspace(context), 'experiment', id, resultId, 'retry:' + key, hash([id, resultId])), state: 'queued' };
    },
    async deleteCase(context, runId, resultId) {
      if (!await records.deleteEntries(workspace(context), 'experiment', { runId, resultId })) throw trajectoryResultMissing();
      return { deleted: true, experimentDeleted: false };
    },
    async deleteRun(context, id) {
      await records.deleteRun(workspace(context), 'experiment', id, true);
      return { deleted: true, cancellationPending: false };
    },
    async stopOwnedRuns(context) {
      return records.cancel(workspace(context), 'experiment');
    },
  };

  let nextWatch = 0;
  let watcherOffset = 0;
  const watchCursor = new Map<string, string>();
  async function watchOnce(context: WorkspaceContext) {
    if (Date.now() < nextWatch) return false;
    nextWatch = Date.now() + 4_000;
    let worked = false;
    const watches = await records.watchers(context, watcherOffset);
    watcherOffset = watches.length < 10 ? 0 : watcherOffset + watches.length;
    for (const { owner, run } of watches) {
      if (!run.watchEnabledAt || !run.watchedAgent) continue;
      const ctx = { ...context, principalId: owner };
      const page = await observation.listIndexedTraceDetails(ctx, { cursor: watchCursor.get(run.runId) ?? '', limit: 50, ownReceiptsOnly: true });
      if (page.nextCursor) watchCursor.set(run.runId, page.nextCursor);
      else watchCursor.delete(run.runId);
      for (const trace of page.items) {
        if (executionProjection.summarize(trace).find(row => !row.isSubagent)?.agentName !== run.watchedAgent || trace.startedAt < run.watchEnabledAt || trace.status === 'running' || trace.indexing) continue;
        try {
          worked = await records.appendWatched(ctx, run.runId, source(run.runId, { executionId: trace.traceId }, trace)) || worked;
        } catch (error) {
          if (!(error instanceof ApplicationError) || error.definition.code !== 'TRAJECTORY_EVIDENCE_REQUIRED') throw error;
        }
      }
    }
    return worked;
  }

  async function workOnce(context: WorkspaceContext) {
    const claim = await records.claim(context, leaseMs);
    if (!claim) return watchOnce(context);
    const cancel = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, cancel.signal]) : cancel.signal;
    let renewal = Promise.resolve();
    const heartbeat = setInterval(() => {
      renewal = renewal.then(async () => {
        if (!signal.aborted && !await records.renew(context, claim, leaseMs)) cancel.abort();
      }).catch(() => cancel.abort());
    }, Math.max(50, Math.floor(leaseMs / 3)));
    const ctx = { ...context, signal, principalId: claim.owner };
    let row: TrajectoryResult;
    try {
      if (!claim.evidence) throw trajectoryError('TRAJECTORY_EVIDENCE_REQUIRED', 'invalid-content', '缺少评测使用的 Trace 证据。');
      if (claim.definition.evaluatorIds.includes(taskCompletion) && !claim.evidence.output.trim()) {
        throw trajectoryError('TRAJECTORY_OUTPUT_REQUIRED', 'invalid-content', '任务完成度评测需要真实的 Agent 输出。');
      }
      const evidence = claim.evidence;
      const builtin = claim.definition.evaluatorIds.filter(isBuiltin);
      const { invalidPart, ...result } = builtin.length
        ? await evaluateNativeTrajectory(ctx, builtin, evidence, judge, { retainPartial: claim.kind === 'experiment' }) : {};
      const customEvaluations = [];
      let lastFailure: unknown;
      let completedCustom = 0;
      for (const evaluator of claim.definition.customEvaluators ?? []) {
        try {
          customEvaluations.push(await judgeCustomTrajectory(ctx, evaluator, evidence, judge, options.customEvaluatorSkillTool));
          completedCustom += 1;
        } catch (error) {
          if (signal.aborted) throw error;
          lastFailure = error;
          const details = diagnostic(error, ctx, true);
          customEvaluations.push({ evaluatorId: evaluator.id, evaluatorName: evaluator.name, evaluatorVersion: evaluator.version,
            score: null, reason: details.userMessage, errorCode: details.errorCode, errorId: details.errorId, requestId: details.requestId });
        }
      }
      if (!builtin.length && !completedCustom && lastFailure) throw lastFailure;
      const scored = customEvaluations.flatMap(item => item.score === null ? [] : [item.score]);
      row = { ...claim.row, ...result, status: 'done',
        ...(invalidPart && { diagnostic: diagnostic(invalidPart.error, ctx, true) }),
        ...(customEvaluations.length && { customEvaluations,
        customEvaluationScore: scored.length ? scored.reduce((sum, score) => sum + score, 0) / scored.length : null }) };
    } catch (error) {
      if (signal.aborted) return true;
      const details = diagnostic(error, ctx, true);
      row = { ...claim.row, status: 'failed', errorMessage: details.userMessage, diagnostic: details };
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }
    if (!signal.aborted) await records.finish(context, claim, row);
    return true;
  }
  return { standalone, experiments, workOnce };
}
