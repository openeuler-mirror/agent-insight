import { randomUUID } from 'node:crypto';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import { evaluationOperationKey, invalidEvaluationRequest, requestError } from '../validation/evaluation-request-input';
import { traceValues } from '../application/evaluation-requests';
import type { DatasetService } from '../interfaces/dataset-service';
import type { EvaluationBatchRow, EvaluationBatchService, EvaluationBatchTask } from '../interfaces/evaluation-batch-service';

interface StoredRow {
  row: EvaluationBatchRow;
  readonly ready?: boolean;
}

interface Run {
  readonly id: string;
  readonly state: 'running' | 'evaluating';
  readonly previous: ReadonlyMap<string, EvaluationBatchRow>;
  readonly settleAt: number;
  readonly grade: boolean;
  readonly requestId: string;
}

interface StoredTask {
  task: EvaluationBatchTask;
  readonly rows: Map<string, StoredRow>;
  run?: Run;
}

interface Owner {
  readonly tasks: Map<string, StoredTask>;
  readonly operations: Map<string, { fingerprint: string; result: Promise<unknown> }>;
}

const missing = () => requestError('EVALUATION_BATCH_NOT_FOUND', 'not-found', '未找到该批量评测任务。');
const conflict = () => requestError('EVALUATION_BATCH_CONFLICT', 'conflict', '批量评测任务正在运行，或请求与当前状态冲突。');

export function createEvaluationBatchMock({
  datasets, readTrace, reporter, now = Date.now,
}: {
  datasets: Pick<DatasetService, 'get'>; readTrace: ObservationService['getTraceDetail']; reporter?: ErrorReporter; now?: () => number;
}): EvaluationBatchService {
  const owners = new Map<string, Owner>();
  const scope = (context: CallContext) => JSON.stringify([context.projectId, context.principalId]);
  function owner(context: CallContext) {
    const key = scope(context);
    let state = owners.get(key);
    if (!state) {
      state = { tasks: new Map(), operations: new Map() };
      owners.set(key, state);
    }
    return state;
  }

  async function once<T>(context: CallContext, namespace: string, key: string, input: unknown, action: () => Promise<T>): Promise<T> {
    evaluationOperationKey(key);
    const op = JSON.stringify([namespace, key]);
    const operations = owner(context).operations;
    const fingerprint = JSON.stringify(input);
    const before = operations.get(op);
    if (before) {
      if (before.fingerprint !== fingerprint) throw conflict();
      return structuredClone(await before.result) as T;
    }
    const result = Promise.resolve().then(action);
    operations.set(op, { fingerprint, result });
    try {
      return structuredClone(await result);
    } catch (error) {
      operations.delete(op);
      throw error;
    }
  }

  function finish(item: StoredTask) {
    const run = item.run;
    if (!run || run.settleAt > now()) return;
    for (const id of run.previous.keys()) {
      const source = item.rows.get(id);
      if (!source) continue;
      const code = 'BATCH_OUTPUT_MISSING';
      const message = '没有可评分输出。';
      const failed = run.grade && !source.ready;
      const failure = failed ? reporter?.capture(requestError(code, 'invalid-content', message),
        { requestId: run.requestId, module: 'evaluation', jobId: run.id }).response : undefined;
      source.row = { id, input: source.row.input, traceId: source.row.traceId,
        status: !run.grade ? 'executed' : source.ready ? 'pass' : 'fail',
        ...(run.grade && { score: source.ready ? 100 : 0 }),
        ...(failed && { error: { code, errorId: failure?.error_id ?? randomUUID(), message } }) };
    }
    item.run = undefined;
  }

  function visible(item: StoredTask): EvaluationBatchTask {
    finish(item);
    return { ...item.task, activeRun: item.run ? { id: item.run.id, state: item.run.state } : null };
  }

  function find(context: CallContext, id: string) {
    const item = owner(context).tasks.get(id);
    if (!item) throw missing();
    finish(item);
    return item;
  }

  function abort(item: StoredTask) {
    if (!item.run) return { id: item.task.id, resetCases: 0 };
    const { id, previous } = item.run;
    for (const [rowId, row] of previous) {
      const stored = item.rows.get(rowId);
      if (stored) stored.row = row;
    }
    item.run = undefined;
    return { id, resetCases: previous.size };
  }

  async function traceRows(context: WorkspaceContext, traces: readonly { traceId: string; revision: string }[]): Promise<StoredRow[]> {
    const found: StoredRow[] = [];
    for (const source of traces) {
      const trace = await readTrace(context, source.traceId);
      if (trace.revision !== source.revision) throw requestError('BATCH_TRACE_CHANGED', 'conflict', '所选 Trace 已更新。');
      const { input, output } = traceValues(trace);
      found.push({ row: { id: trace.traceId, input: typeof input === 'string' ? input : JSON.stringify(input),
        traceId: trace.traceId, status: 'executed' }, ready: output !== null });
    }
    return found;
  }

  return {
    async list(context) {
      return [...owner(context).tasks.values()].map(visible).reverse().map(row => structuredClone(row));
    },
    create(context, taskName, config, key) {
      return once(context, 'create', key, [taskName, config], async () => {
        const rows = new Map<string, StoredRow>();
        if (config.sourceMode === 'dataset') {
          const source = await datasets.get(context, config.dataset.id, config.dataset.revision);
          if (source.digest !== config.dataset.digest) throw conflict();
          for (const item of source.cases) rows.set(item.id, { row: { id: item.id, input: item.input, status: 'pending' },
            ready: Boolean(item.expectedOutput.trim()) });
        }
        const id = 'evaluation-batch-mock-' + randomUUID();
        const task = { kind: 'batch' as const, id, taskName, createdAt: new Date(now()).toISOString(), config, activeRun: null };
        owner(context).tasks.set(id, { task: structuredClone(task), rows });
        return task;
      });
    },
    async read(context, id) {
      const item = find(context, id);
      return structuredClone({ ...visible(item), rows: [...item.rows.values()].map(row => row.row) });
    },
    async rename(context, id, taskName) {
      const item = find(context, id);
      item.task = { ...item.task, taskName };
      return structuredClone(visible(item));
    },
    run(context, id, command, key) {
      return once(context, 'run:' + id, key, command, async () => {
        const item = find(context, id);
        if (command.action === 'abort') return { id: abort(item).id, state: 'cancelled' };
        if (item.run) throw conflict();
        const config = item.task.config;
        let caseIds: readonly string[];
        if (command.action === 'evaluate') {
          if (config.sourceMode !== 'trace') throw invalidEvaluationRequest();
          const supplied = await traceRows(context, command.traces);
          if (item.run) throw conflict();
          for (const row of supplied) item.rows.set(row.row.id, row);
          caseIds = [...new Set(supplied.map(row => row.row.id))];
        } else caseIds = command.caseIds;
        const selected = caseIds.map(caseId => {
          const row = item.rows.get(caseId);
          if (!row) throw missing();
          return row;
        });
        const evaluating = command.action === 'evaluate' || command.action === 'retry-evaluate';
        if (!evaluating && config.sourceMode !== 'dataset') throw invalidEvaluationRequest();
        if (command.action === 'retry-evaluate' && selected.some(row => row.row.status === 'pending')) throw conflict();
        const state = evaluating ? 'evaluating' : 'running';
        const previous = new Map(selected.map(row => [row.row.id, row.row]));
        for (const row of selected) row.row = { id: row.row.id, input: row.row.input, traceId: row.row.traceId, status: state };
        const runId = randomUUID();
        item.run = { id: runId, state, previous, settleAt: now() + 900, requestId: context.requestId,
          grade: evaluating || (config.sourceMode === 'dataset' && config.autoEval) };
        return { id: runId, state: 'queued' };
      });
    },
    async stopOwnedRuns(context) {
      let abortedBatchRuns = 0;
      let resetCases = 0;
      for (const item of owner(context).tasks.values()) {
        finish(item);
        if (!item.run) continue;
        abortedBatchRuns++;
        resetCases += abort(item).resetCases;
      }
      return { abortedBatchRuns, resetCases };
    },
  };
}
