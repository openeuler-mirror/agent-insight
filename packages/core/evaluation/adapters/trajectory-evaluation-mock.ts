import { randomUUID } from 'node:crypto';
import { canRetryTrajectoryCase } from '../application/trajectory-judge';
import type { CallContext } from '../../foundation/common/context/call-context';
import {
  invalidTrajectoryInput, parseTrajectoryDraft, parseTrajectoryWatch, trajectoryError, trajectoryIdentifier,
} from '../validation/trajectory-evaluation-input';
import type {
  TrajectoryDiagnostic, TrajectoryEvaluationService, TrajectoryInput, TrajectoryResult,
  TrajectoryResultQuery, TrajectoryRun, TrajectoryRunDeletion,
} from '../interfaces/trajectory-evaluation-service';

type Target = { readonly taskId: string; readonly executionId?: never } | { readonly executionId: string; readonly taskId?: never };
type ScoringTarget = Target & { readonly caseId?: string };

interface MockEvidence {
  readonly traceId?: string;
  readonly traceInput?: string;
  readonly traceOutput?: string;
  readonly agent?: string;
  readonly failure?: TrajectoryDiagnostic;
}

export interface TrajectoryEvaluationMockOptions {
  readonly now?: () => number;
  readonly runIdPrefix?: string;
  readonly pendingMs?: number;
  readonly runningMs?: number;
  readonly evidence?: (context: CallContext, target: Target) => MockEvidence | undefined;
}

type RunMetadata = Pick<TrajectoryRun,
  'runId' | 'taskTitle' | 'taskDescription' | 'taskScope' | 'skillName' | 'skillVersion' | 'evaluatorIds' | 'source' | 'createdAt'>;

type MockRun = RunMetadata & {
  autoWatch: boolean;
  watchedAgent?: string;
};

interface MockResult {
  readonly row: TrajectoryResult;
  readonly createdAt: number;
  readonly datasetCaseKey?: string;
  readonly cancelledAt?: number;
  readonly failure?: TrajectoryDiagnostic;
}

interface OwnerRecords {
  readonly runs: Map<string, MockRun>;
  readonly results: Map<string, MockResult>;
  readonly submissions: Map<string, { fingerprint: string; runId: string }>;
  readonly retries: Map<string, { id: string; runId: string; caseId: string }>;
}

const emptyDeletion: TrajectoryRunDeletion = { deletedResults: 0, deletedEvaluations: 0, deletedSkillIssues: 0 };
const trajectoryEvaluator = 'preset-agent-trace-quality';
const resultEvaluator = 'preset-agent-task-completion';
const notFound = () => trajectoryError('TRAJECTORY_RUN_NOT_FOUND', 'not-found', '未找到该轨迹评测批次。');
const busy = () => trajectoryError('TRAJECTORY_BUSY', 'conflict', '批次含有待评测或正在评测的结果，请等待完成后再删除。');
const active = (row: TrajectoryResult) => row.status === 'pending' || row.status === 'running';
const timestamp = (time: number) => new Date(time).toISOString();

function nonNegativeDuration(time: number) {
  if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('Mock duration must be a non-negative integer.');
  return time;
}

function selectPage(limit: number | undefined, fallback: number) {
  if (limit === undefined) return fallback;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > fallback) throw invalidTrajectoryInput();
  return limit;
}

function targetKey(target: { readonly taskId?: string | null; readonly executionId?: string | null }) {
  return target.taskId ? 'task:' + target.taskId : 'execution:' + target.executionId;
}

function scoringTargets(input: TrajectoryInput): readonly ScoringTarget[] {
  if (input.mode === 'traces') return input.taskIds.map(taskId => ({ taskId }));
  if (input.mode === 'pairs') return input.pairs;
  return [];
}

function latestCase(results: readonly TrajectoryResult[], records: ReadonlyMap<string, MockResult>) {
  const seen = new Set<string>();
  return results.filter(row => {
    const key = records.get(row.id)?.datasetCaseKey;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function selectAgent(results: readonly TrajectoryResult[]) {
  const agents = new Set(results.map(row => row.traceAgentName).filter((name): name is string => Boolean(name)));
  return agents.size === 1 ? agents.values().next().value : undefined;
}

function matchesResult(row: TrajectoryResult, query: TrajectoryResultQuery) {
  return (!query.runId || row.evaluatorRunId === query.runId)
    && (!query.taskId || row.taskId === query.taskId)
    && (!query.executionId || (row.executionId ?? row.taskId) === query.executionId)
    && (!query.datasetId || row.datasetId === query.datasetId);
}

function summarizeRun(run: MockRun, results: readonly TrajectoryResult[]): TrajectoryRun {
  const done = results.filter(result => result.status === 'done');
  const scores = done.flatMap(result => {
    const values = [result.trajectoryScore, result.resultEvaluationScore, result.customEvaluationScore]
      .filter((score): score is number => typeof score === 'number');
    return values.length ? [values.reduce((sum, score) => sum + score, 0) / values.length] : [];
  });
  return {
    ...run,
    evaluatorIds: [...run.evaluatorIds],
    executionAgent: selectAgent(results) ?? run.watchedAgent,
    traceCount: results.length,
    doneCount: done.length,
    runningCount: results.filter(active).length,
    failedCount: results.filter(result => result.status === 'failed').length,
    avgScore: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
  };
}

export function createTrajectoryEvaluationMock(options: TrajectoryEvaluationMockOptions = {}): TrajectoryEvaluationService {
  return createTrajectoryEvaluationSimulator(options);
}

export interface TrajectoryEvaluationSimulator extends TrajectoryEvaluationService {
  readRun(context: CallContext, runId: string): Promise<{ run: TrajectoryRun; results: readonly TrajectoryResult[] }>;
  cancelRun(context: CallContext, runId: string): Promise<void>;
  retryCase(context: CallContext, runId: string, caseId: string, key: string): Promise<{ id: string; state: 'queued' }>;
}

export function createTrajectoryEvaluationSimulator(options: TrajectoryEvaluationMockOptions = {}): TrajectoryEvaluationSimulator {
  const now = options.now ?? Date.now;
  const pendingMs = nonNegativeDuration(options.pendingMs ?? 1000);
  const runningMs = nonNegativeDuration(options.runningMs ?? 2000);
  const owners = new Map<string, OwnerRecords>();

  function records(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let owned = owners.get(key);
    if (!owned) {
      owned = { runs: new Map(), results: new Map(), submissions: new Map(), retries: new Map() };
      owners.set(key, owned);
    }
    return owned;
  }

  function view(record: MockResult, run: MockRun, time: number): TrajectoryResult {
    const { row, createdAt, failure, cancelledAt } = record;
    if (cancelledAt !== undefined) return { ...row, status: 'cancelled', updatedAt: timestamp(cancelledAt) };
    const runningAt = createdAt + pendingMs;
    const finishedAt = runningAt + runningMs;
    if (time < runningAt) return row;
    if (time < finishedAt) return { ...row, status: 'running', updatedAt: timestamp(runningAt) };
    const updatedAt = timestamp(finishedAt);
    if (failure) return { ...row, status: 'failed', errorMessage: failure.userMessage, diagnostic: failure, updatedAt };

    const trajectoryScore = run.evaluatorIds.includes(trajectoryEvaluator) ? 0.82 : null;
    const resultEvaluationScore = run.evaluatorIds.includes(resultEvaluator) ? 0.91 : null;
    const customEvaluations = run.evaluatorIds
      .filter(id => id !== trajectoryEvaluator && id !== resultEvaluator)
      .map(evaluatorId => ({ evaluatorId, score: 0.76 }));
    return {
      ...row, status: 'done', updatedAt, trajectoryScore, resultEvaluationScore,
      customEvaluationScore: customEvaluations[0]?.score ?? null,
      dimensionScores: trajectoryScore === null ? null : { completeness: 0.83, toolUse: 0.81 },
      customEvaluations,
    };
  }

  function resultRows(owned: OwnerRecords, time: number) {
    return [...owned.results.values()].reverse().map(record => view(record, owned.runs.get(record.row.evaluatorRunId)!, time));
  }

  return {
    async listRuns(context, query) {
      const { skillName, skillVersion, scope, includeRunId, autoWatchOnly, excludeGrayscale, latestByCase } = query;
      const limit = selectPage(query.limit, 50);
      const offset = query.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw invalidTrajectoryInput();
      const owned = records(context);
      const filtered = [...owned.runs.values()].reverse().filter(run =>
        (!skillName || run.skillName === skillName)
        && (skillVersion === undefined || run.skillVersion === skillVersion)
        && (!scope || run.taskScope === scope)
        && (!autoWatchOnly || run.autoWatch)
        && (!excludeGrayscale || run.source !== 'grayscale-ab'));
      const page = filtered.slice(offset, offset + limit);
      const extra = includeRunId && !page.some(run => run.runId === includeRunId)
        ? filtered.find(run => run.runId === includeRunId) : undefined;
      const rows = resultRows(owned, now());
      const runs = (extra ? [extra, ...page] : page).map(run => {
        const runRows = rows.filter(row => row.evaluatorRunId === run.runId);
        return summarizeRun(run, latestByCase ? latestCase(runRows, owned.results) : runRows);
      });
      const hasMore = offset + page.length < filtered.length;
      return { runs, hasMore, nextOffset: hasMore ? offset + page.length : null };
    },

    async listResults(context, query) {
      const limit = selectPage(query.limit, 500);
      const owned = records(context);
      const rows = resultRows(owned, now()).filter(row => matchesResult(row, query));
      return { results: structuredClone((query.latestByCase ? latestCase(rows, owned.results) : rows).slice(0, limit)) };
    },

    async getResult(context, id) {
      const owned = records(context);
      const record = owned.results.get(trajectoryIdentifier(id));
      if (!record) throw trajectoryError('TRAJECTORY_RESULT_NOT_FOUND', 'not-found', '未找到该轨迹评分结果。');
      return structuredClone(view(record, owned.runs.get(record.row.evaluatorRunId)!, now()));
    },

    async submit(context, body, key) {
      if (typeof key !== 'string' || !/^[!-~]{1,256}$/.test(key)) throw invalidTrajectoryInput();
      const draft = parseTrajectoryDraft(body);
      const owned = records(context);
      const fingerprint = JSON.stringify(draft);
      const prior = owned.submissions.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw trajectoryError('TRAJECTORY_IDEMPOTENCY_CONFLICT', 'conflict', '幂等键已用于其他轨迹评测请求。');
        }
        return { success: true, evaluatorRunId: prior.runId };
      }

      const existing = draft.evaluatorRunId ? owned.runs.get(draft.evaluatorRunId) : undefined;
      if (draft.evaluatorRunId && !existing) throw notFound();
      const time = now();
      const existingTargets = existing ? new Set([...owned.results.values()]
        .filter(item => item.row.evaluatorRunId === existing.runId)
        .filter(item => view(item, existing, time).status !== 'failed')
        .map(item => targetKey(item.row))) : new Set<string>();
      const targets = scoringTargets(draft.input).filter(item => !existingTargets.has(targetKey(item)));
      if (!targets.length && draft.input.mode !== 'empty') {
        throw trajectoryError('TRAJECTORY_NO_NEW_TARGETS', 'conflict', '提交的执行记录均已存在于该评测批次。');
      }

      const createdAt = timestamp(time);
      const watcher = draft.input.mode === 'empty' ? draft.input.watchedAgent : undefined;
      const run: MockRun = existing ?? {
        runId: (options.runIdPrefix ?? '') + randomUUID(), taskTitle: draft.taskTitle, taskDescription: draft.taskDescription,
        taskScope: draft.skillName && draft.skillVersion !== undefined ? 'skill-case-analysis' : undefined,
        skillName: draft.skillName, skillVersion: draft.skillVersion, evaluatorIds: draft.evaluators,
        source: 'standalone', createdAt, autoWatch: Boolean(watcher), watchedAgent: watcher,
      };
      const dataset = draft.input.mode === 'pairs' ? draft.input.dataset : undefined;
      const referenceDatasets = draft.input.mode === 'traces' ? draft.input.referenceDatasets : undefined;
      const inputEvidence = dataset ? { dataset } : referenceDatasets?.length ? { referenceDatasets } : undefined;
      const pending: MockResult[] = targets.map(item => {
        const evidence = options.evidence?.(context, item);
        const row: TrajectoryResult = {
          id: randomUUID(), evaluatorRunId: run.runId,
          caseId: item.caseId, datasetId: dataset?.id, rawAnalysis: inputEvidence,
          taskId: item.taskId, executionId: item.executionId, traceId: evidence?.traceId,
          traceInput: evidence?.traceInput ?? item.taskId ?? item.executionId,
          traceOutput: evidence?.traceOutput, traceAgentName: evidence?.agent ?? 'mock-agent',
          status: 'pending', trajectoryScore: null, resultEvaluationScore: null, customEvaluationScore: null,
          createdAt, updatedAt: createdAt,
        };
        const datasetCaseKey = dataset && item.caseId
          ? JSON.stringify([dataset.id, dataset.revision, dataset.digest, item.caseId]) : undefined;
        return { row, createdAt: time, datasetCaseKey, failure: evidence?.failure && structuredClone(evidence.failure) };
      });
      if (!existing) owned.runs.set(run.runId, run);
      for (const record of pending) owned.results.set(record.row.id, record);
      owned.submissions.set(key, { fingerprint, runId: run.runId });
      return { success: true, evaluatorRunId: run.runId };
    },

    async readRun(context, runId) {
      const owned = records(context);
      const run = owned.runs.get(runId);
      if (!run) throw notFound();
      const rows = resultRows(owned, now()).filter(row => row.evaluatorRunId === runId);
      return structuredClone({ run: summarizeRun(run, rows), results: rows });
    },

    async stopOwnedRuns(context) {
      const owned = records(context);
      const affected = new Set<string>();
      let cancelledEvalRows = 0;
      const time = now();
      for (const [id, record] of owned.results) {
        const run = owned.runs.get(record.row.evaluatorRunId);
        if (!run || !active(view(record, run, time))) continue;
        affected.add(record.row.evaluatorRunId);
        owned.results.set(id, { ...record, cancelledAt: time });
        cancelledEvalRows++;
      }
      return { cancelledEvalRows, abortedEvalRuns: affected.size };
    },

    async cancelRun(context, runId) {
      const owned = records(context);
      const run = owned.runs.get(runId);
      if (!run) throw notFound();
      const time = now();
      for (const [id, record] of owned.results) {
        if (record.row.evaluatorRunId === runId && active(view(record, run, time))) {
          owned.results.set(id, { ...record, cancelledAt: time });
        }
      }
    },

    async retryCase(context, runId, caseId, key) {
      if (!/^[!-~]{1,256}$/.test(key)) throw invalidTrajectoryInput();
      const owned = records(context);
      const previous = owned.retries.get(key);
      if (previous) {
        if (previous.runId !== runId || previous.caseId !== caseId) {
          throw trajectoryError('TRAJECTORY_IDEMPOTENCY_CONFLICT', 'conflict', '幂等键已用于其他轨迹评测请求。');
        }
        return { id: previous.id, state: 'queued' };
      }
      const run = owned.runs.get(runId);
      if (!run) throw notFound();
      const record = owned.results.get(caseId);
      if (!record || record.row.evaluatorRunId !== runId) {
        throw trajectoryError('TRAJECTORY_RESULT_NOT_FOUND', 'not-found', '未找到该轨迹评分结果。');
      }
      const time = now();
      if (!canRetryTrajectoryCase(run.evaluatorIds, view(record, run, time))) {
        throw trajectoryError('TRAJECTORY_RETRY_NOT_ALLOWED', 'conflict', '只有部分评测、失败或取消的用例可以重评。');
      }
      const id = randomUUID();
      owned.results.set(caseId, { ...record, createdAt: time, cancelledAt: undefined, failure: undefined,
        row: { ...record.row, updatedAt: timestamp(time) } });
      owned.retries.set(key, { id, runId, caseId });
      return { id, state: 'queued' };
    },

    async setAutoWatch(context, body) {
      const { evaluatorRunId, autoWatch } = parseTrajectoryWatch(body);
      const owned = records(context);
      const run = owned.runs.get(evaluatorRunId);
      if (!run) throw notFound();
      const results = resultRows(owned, now()).filter(row => row.evaluatorRunId === evaluatorRunId);
      const watchedAgent = run.watchedAgent ?? selectAgent(results);
      if (autoWatch && !watchedAgent) {
        throw trajectoryError('TRAJECTORY_WATCH_AGENT_REQUIRED', 'invalid-input', '开启自动观测需要指定 Agent 或批次中的执行记录来自同一 Agent。');
      }
      run.autoWatch = autoWatch;
      run.watchedAgent = watchedAgent;
      return { success: true, evaluatorRunId, autoWatch, watchedAgent: watchedAgent ?? '' };
    },

    async deleteRun(context, id) {
      const runId = trajectoryIdentifier(id);
      const owned = records(context);
      if (!owned.runs.has(runId)) return { ...emptyDeletion };
      const rows = resultRows(owned, now()).filter(row => row.evaluatorRunId === runId);
      if (rows.some(active)) throw busy();
      for (const row of rows) owned.results.delete(row.id);
      owned.runs.delete(runId);
      return { ...emptyDeletion, deletedResults: rows.length };
    },

    async deleteResult(context, selector) {
      const runId = selector.runId === undefined ? undefined : trajectoryIdentifier(selector.runId);
      const resultId = selector.resultId === undefined ? undefined : trajectoryIdentifier(selector.resultId);
      const taskId = selector.taskId === undefined ? undefined : trajectoryIdentifier(selector.taskId);
      if (!resultId && !taskId) throw invalidTrajectoryInput();
      const owned = records(context);
      const rows = resultRows(owned, now()).filter(row => (!runId || row.evaluatorRunId === runId)
        && (resultId ? row.id === resultId : row.taskId === taskId));
      if (rows.some(active)) throw busy();
      for (const row of rows) owned.results.delete(row.id);
      return { deleted: rows.length };
    },
  };
}
