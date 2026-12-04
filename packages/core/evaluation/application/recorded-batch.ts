import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService } from '../../observation/interfaces/trace-service';
import type { DatasetService } from '../interfaces/dataset-service';
import type { EvaluationBatchConfig, EvaluationBatchRow, EvaluationBatchService, EvaluationBatchTask, RecordedTraceSelection } from '../interfaces/evaluation-batch-service';
import type { EvaluationValue, EvaluatorRegistry, EvaluatorResult } from '../interfaces/evaluation-service';
import type { ExperimentExecutor } from '../interfaces/experiment-service';
import {
  evaluationOperationKey, evaluationTraceId, invalidEvaluationRequest, requestError, requestText,
} from '../validation/evaluation-request-input';
import { traceValues } from './evaluation-requests';
import { maxRecordedBatchText } from '../interfaces/evaluation-batch-service';

export type RunReceipt = Awaited<ReturnType<EvaluationBatchService['run']>>;

interface BatchDatasetCase {
  readonly caseId: string;
  readonly input: string;
  readonly reference: string;
  readonly runtimeVersion: string;
}

type BatchSource = RecordedTraceSelection | BatchDatasetCase;

interface BatchExecution {
  readonly output: ArtifactRef;
  readonly traceId?: string;
}

interface BatchWorkItem {
  readonly source: BatchSource;
  readonly execution?: BatchExecution;
}

export interface BatchWork {
  readonly kind: 'evaluate' | 'execute';
  readonly items: readonly BatchWorkItem[];
}

export interface SavedBatchRow extends BatchWorkItem {
  readonly row: EvaluationBatchRow;
  readonly evaluations?: readonly EvaluatorResult[];
}

export interface RecordedBatchSnapshot {
  readonly task: EvaluationBatchTask;
  readonly rows: readonly SavedBatchRow[];
  readonly work?: BatchWork;
}

export interface ClaimedRecordedBatch {
  readonly ownerId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly config: EvaluationBatchConfig;
  readonly work: BatchWork;
}

export type BatchCommand = { cancel: true } | { runId: string; sources: readonly RecordedTraceSelection[] } |
  { runId: string; selection: { action: 'start' | 'retry-execute' | 'retry-evaluate'; caseIds: readonly string[] } };

export interface RecordedBatchRepository {
  findCreate(context: WorkspaceContext, key: string, digest: string): Promise<EvaluationBatchTask | undefined>;
  create(context: WorkspaceContext, task: EvaluationBatchTask, key: string, digest: string, rows: readonly SavedBatchRow[]): Promise<EvaluationBatchTask>;
  list(context: WorkspaceContext): Promise<readonly RecordedBatchSnapshot[]>;
  read(context: WorkspaceContext, id: string): Promise<RecordedBatchSnapshot | undefined>;
  rename(context: WorkspaceContext, id: string, name: string): Promise<RecordedBatchSnapshot | undefined>;
  command(context: WorkspaceContext, id: string, key: string, digest: string, command: BatchCommand): Promise<RunReceipt>;
  cancelOwned(context: WorkspaceContext): Promise<{ abortedBatchRuns: number; resetCases: number }>;
  claim(context: WorkspaceContext, token: string, leaseMs: number): Promise<ClaimedRecordedBatch | undefined>;
  renew(context: WorkspaceContext, claim: ClaimedRecordedBatch, token: string, leaseMs: number): Promise<boolean>;
  saveProgress(context: WorkspaceContext, claim: ClaimedRecordedBatch, token: string, remaining: BatchWork, row?: SavedBatchRow): Promise<boolean>;
}

export const recordedBatchNotFound = () => requestError('EVALUATION_BATCH_NOT_FOUND', 'not-found', '未找到对应的批量评测任务或用例。');
export const recordedBatchConflict = () => requestError('EVALUATION_BATCH_CONFLICT', 'conflict', '批量评测任务正在运行，或请求与当前状态冲突。');
export const batchOutputRequired = () => requestError('EVALUATION_BATCH_OUTPUT_REQUIRED', 'invalid-content', '该用例还没有可评估的 Agent 输出。');
const unavailableEvaluator = () => requestError('EVALUATION_BATCH_EVALUATOR_UNAVAILABLE', 'invalid-input', '请选择已注册的结果评估器。');
const unavailableRuntime = () => requestError('EVALUATION_BATCH_RUNTIME_UNAVAILABLE', 'unavailable', '指定的批量评测执行端或版本未配置。');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const str = (value: EvaluationValue) => typeof value === 'string' ? value : JSON.stringify(value);
const noTrajectory = { async read() { throw unavailableEvaluator(); } };

function batchCaseId(source: BatchSource) {
  return 'caseId' in source ? source.caseId : source.traceId;
}

function displayInput(input: string) {
  return input.slice(0, maxRecordedBatchText);
}

export function createRecordedBatch(deps: {
  records: RecordedBatchRepository;
  readTrace: ObservationService['getTraceDetail'];
  datasets: Pick<DatasetService, 'get'>;
  runtimes: readonly ExperimentExecutor[];
  artifacts: ArtifactStore;
  registry: EvaluatorRegistry;
  reporter: ErrorReporter;
  leaseMs?: number;
}): EvaluationBatchService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  const { records, readTrace, datasets, runtimes, artifacts, registry, reporter, leaseMs = 30_000 } = deps;

  function getRuntime(target: string, version?: string) {
    const runtime = runtimes.find(item => item.key === target && (version === undefined || version === item.version));
    if (!runtime) throw unavailableRuntime();
    return runtime;
  }

  function errorRow(context: WorkspaceContext, runId: string, row: EvaluationBatchRow, error: unknown): EvaluationBatchRow {
    const response = reporter.capture(error, { module: 'evaluation', requestId: context.requestId, jobId: runId }).response;
    return { ...row, status: 'fail', error: { code: response.code, message: response.message, errorId: response.error_id } };
  }

  async function evaluate(context: WorkspaceContext, job: ClaimedRecordedBatch, item: BatchWorkItem): Promise<SavedBatchRow> {
    const { source, execution } = item;
    let row: EvaluationBatchRow = 'caseId' in source
      ? { id: source.caseId, input: displayInput(source.input), status: 'evaluating',
        ...(execution && { canEvaluate: true }), ...(execution?.traceId && { traceId: execution.traceId }) }
      : { id: source.traceId, traceId: source.traceId, input: source.traceId, status: 'evaluating' };
    try {
      let output: EvaluationValue;
      if ('caseId' in source) {
        if (!execution) throw batchOutputRequired();
        const buffers: Uint8Array[] = [];
        for await (const part of await artifacts.read(context, execution.output)) buffers.push(part);
        output = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers));
      } else {
        const trace = await readTrace(context, source.traceId);
        if (trace.revision !== source.revision) throw requestError('EVALUATION_BATCH_TRACE_CHANGED', 'conflict', 'The selected Trace revision has changed.');
        const values = traceValues(trace);
        row = { ...row, input: displayInput(str(values.input)) };
        if (values.output === null) throw batchOutputRequired();
        if (str(values.output).length > maxRecordedBatchText) {
          throw requestError('EVALUATION_BATCH_OUTPUT_LIMIT', 'payload-too-large', 'The recorded Agent output exceeds the evaluator input limit.');
        }
        output = values.output;
      }
      const evaluations: EvaluatorResult[] = [];
      let firstFailure: ApplicationError | undefined;
      for (const ref of job.config.evaluators) {
        context.signal?.throwIfAborted();
        const evaluator = registry.get(ref);
        if (!evaluator || evaluator.required.includes('trajectory')) throw unavailableEvaluator();
        if (evaluator.required.includes('reference') && !source.reference?.trim()) {
          firstFailure ??= requestError('EVALUATION_BATCH_REFERENCE_REQUIRED', 'invalid-content', 'Provide a reference answer for this Trace.');
          evaluations.push({ caseId: row.id, evaluator: ref, status: 'unscored', reason: firstFailure.definition.safeMessage });
          continue;
        }
        evaluations.push(await evaluator.evaluate(context, { caseId: row.id, output, reference: source.reference }, noTrajectory));
      }
      const scores = evaluations.flatMap(result => {
        if (result.status !== 'scored') return [];
        if (!Number.isFinite(result.score) || !Number.isFinite(result.minimum) || !Number.isFinite(result.maximum) ||
          result.minimum >= result.maximum || result.score < result.minimum || result.score > result.maximum) {
          throw requestError('EVALUATION_BATCH_SCORE_INVALID', 'internal', 'The evaluator returned an invalid score.');
        }
        return [(result.score - result.minimum) / (result.maximum - result.minimum) * 100];
      });
      if (scores.length) {
        return { ...item, evaluations, row: { ...row, status: 'pass', score: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) } };
      }
      return { ...item, evaluations, row: errorRow(context, job.runId, row, firstFailure ??
        requestError('EVALUATION_BATCH_UNSCORED', 'invalid-content', 'The selected evaluator could not score the recorded evidence.')) };
    } catch (error) {
      context.signal?.throwIfAborted();
      if (!('caseId' in source) &&
          (!(error instanceof ApplicationError) || ['unavailable', 'upstream-failure'].includes(error.definition.category))) throw error;
      return { ...item, row: errorRow(context, job.runId, row, error) };
    }
  }

  async function execute(context: WorkspaceContext, job: ClaimedRecordedBatch, source: BatchDatasetCase): Promise<BatchExecution> {
    if (job.config.sourceMode !== 'dataset') throw invalidEvaluationRequest();
    const runtime = getRuntime(job.config.executionTarget, source.runtimeVersion);
    const result = await runtime.executeCase(context, { runId: job.runId, caseId: source.caseId, prompt: source.input, timeoutMs: 120_000 });
    if (!result.text.trim()) throw batchOutputRequired();
    async function* content() { yield Buffer.from(result.text); }
    return { output: await artifacts.put(context, content()), traceId: result.traceId };
  }

  return {
    async list(context) {
      return (await records.list(context)).map(item => item.task);
    },
    async create(context, name, config, key) {
      const operation = evaluationOperationKey(key);
      const digest = hash([name, config]);
      const existing = await records.findCreate(context, operation, digest);
      if (existing) return existing;
      if (!config.evaluators.length || new Set(config.evaluators.map(ref => hash(ref))).size !== config.evaluators.length ||
          config.evaluators.some(ref => {
            const value = registry.get(ref);
            return !value || value.required.includes('trajectory');
          })) throw unavailableEvaluator();
      const rows: SavedBatchRow[] = [];
      if (config.sourceMode === 'dataset') {
        const runtime = getRuntime(config.executionTarget);
        const dataset = await datasets.get(context, config.dataset.id, config.dataset.revision);
        if (dataset.digest !== config.dataset.digest) {
          throw requestError('EVALUATION_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
        }
        if (!dataset.cases.length) throw invalidEvaluationRequest();
        for (const item of dataset.cases) {
          rows.push({ source: { caseId: item.id, input: item.input, reference: item.expectedOutput, runtimeVersion: runtime.version },
            row: { id: item.id, input: displayInput(item.input), status: 'pending' } });
        }
      }
      return records.create(context, { kind: 'batch', id: randomUUID(), taskName: name, createdAt: new Date().toISOString(), config, activeRun: null },
        operation, digest, rows);
    },
    async read(context, id) {
      const item = await records.read(context, id);
      if (!item) throw recordedBatchNotFound();
      const rows = new Map(item.rows.map(({ row }) => [row.id, row]));
      for (const { source, execution } of item.work?.items ?? []) {
        const id = batchCaseId(source);
        const prior = rows.get(id);
        const traceId = 'traceId' in source ? source.traceId : execution?.traceId;
        rows.set(id, {
          id, input: prior?.input ?? id, traceId,
          status: item.work?.kind === 'execute' && !execution ? 'running' : 'evaluating',
        });
      }
      return { ...item.task, rows: [...rows.values()] };
    },
    async rename(context, id, name) {
      const item = await records.rename(context, id, name);
      if (!item) throw recordedBatchNotFound();
      return item.task;
    },
    async run(context, id, command, key) {
      const operation = evaluationOperationKey(key);
      const digest = hash(command);
      if (command.action === 'abort') return records.command(context, id, operation, digest, { cancel: true });
      const runId = randomUUID();
      if (command.action !== 'evaluate') {
        const { caseIds } = command;
        if (!caseIds.length || caseIds.length > (command.action === 'start' ? 100 : 1) ||
            new Set(caseIds.map(caseId => requestText(caseId, 120))).size !== caseIds.length) throw invalidEvaluationRequest();
        return records.command(context, id, operation, digest, { runId, selection: command });
      }
      if (!command.traces.length || command.traces.length > 100 ||
          new Set(command.traces.map(item => evaluationTraceId(item.traceId))).size !== command.traces.length ||
          command.traces.some(item => !/^[0-9a-f]{64}$/u.test(item.revision))) throw invalidEvaluationRequest();
      for (const item of command.traces) {
        if (item.reference !== undefined) requestText(item.reference, maxRecordedBatchText);
      }
      return records.command(context, id, operation, digest, { runId, sources: command.traces });
    },
    async stopOwnedRuns(context) {
      if (!('workspaceId' in context) || typeof context.workspaceId !== 'string') {
        throw requestError('PROJECT_FORBIDDEN', 'forbidden', 'Workspace authorization is required.');
      }
      return records.cancelOwned({ ...context, workspaceId: context.workspaceId });
    },
    async workOnce(context) {
      const token = randomUUID();
      const job = await records.claim(context, token, leaseMs);
      if (!job) return false;
      const controller = new AbortController();
      const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
      const worker = { ...context, signal };
      const owner = { ...worker, principalId: job.ownerId };
      let renewal: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (renewal || signal.aborted) return;
        renewal = records.renew(context, job, token, leaseMs).then(active => {
          if (!active) controller.abort();
        }).catch(() => controller.abort()).finally(() => { renewal = undefined; });
      }, Math.max(1, Math.floor(leaseMs / 3)));
      timer.unref();

      try {
        for (let index = 0; index < job.work.items.length; index++) {
          signal.throwIfAborted();
          let item = job.work.items[index];
          const remaining = { kind: job.work.kind, items: job.work.items.slice(index + 1) };
          let result: SavedBatchRow | undefined;
          if (job.work.kind === 'execute' && 'caseId' in item.source) {
            const pending = { id: item.source.caseId, input: displayInput(item.source.input) };
            if (!item.execution) {
              try {
                item = { ...item, execution: await execute(worker, job, item.source) };
              } catch (error) {
                if (signal.aborted) return true;
                result = { ...item, row: errorRow(owner, job.runId, { ...pending, status: 'running' }, error) };
              }
              if (item.execution && (signal.aborted ||
                  !await records.saveProgress(context, job, token, { ...remaining, items: [item, ...remaining.items] }))) return true;
            }
            if (item.execution && job.config.sourceMode === 'dataset' && !job.config.autoEval) {
              const { traceId } = item.execution;
              result = { ...item, row: { ...pending, status: 'executed', canEvaluate: true, ...(traceId && { traceId }) } };
            }
          }
          result ??= await evaluate(owner, job, item);
          if (signal.aborted || !await records.saveProgress(context, job, token, remaining, result)) return true;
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
