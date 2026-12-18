import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import { evaluationOperationKey, invalidEvaluationRequest, requestError } from '../validation/evaluation-request-input';
import { traceValues } from '../application/evaluation-requests';
import type { DatasetService } from '../interfaces/dataset-service';
import { createTraceBackflow } from '../application/trace-backflow';
import type { SelectBackflowExecutionTrace } from '../interfaces/internal/trace-backflow';
import type {
  EvaluationJobResult, EvaluationJobSpec, EvaluationJobStatus,
  EvaluationPageQuery, EvaluationRequestService, TraceSource,
} from '../interfaces/evaluation-requests-service';

interface Job {
  readonly id: string;
  readonly createdAt: number;
  readonly traceId?: string;
  readonly source: EvaluationJobStatus['source'];
  readonly results: readonly EvaluationJobResult[];
  readonly skillName: string | null;
  cancelled: boolean;
}

interface Owner {
  readonly jobs: Map<string, Job>;
  readonly scores: Map<string, number>;
  readonly operations: Map<string, { digest: string; work: Promise<unknown> }>;
}

interface Dependencies {
  readonly readTrace: (context: WorkspaceContext, id: string) => Promise<ObservationTraceDetail>;
  readonly datasets: DatasetService;
  readonly selectExecutionTrace?: SelectBackflowExecutionTrace;
  readonly maxDatasetBytes?: number;
  readonly now?: () => number;
}

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

function resultPage<T>(items: readonly T[], page: EvaluationPageQuery) {
  const offset = page.cursor === undefined ? 0 : Number(page.cursor);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > items.length ||
      (page.cursor !== undefined && !/^\d+$/.test(page.cursor))) throw invalidEvaluationRequest();
  return { items: items.slice(offset, offset + page.limit),
    ...(offset + page.limit < items.length && { nextCursor: String(offset + page.limit) }) };
}

export function createEvaluationRequestMock({ readTrace, datasets, selectExecutionTrace, maxDatasetBytes, now = Date.now }: Dependencies): EvaluationRequestService {
  const owners = new Map<string, Owner>();
  function owner(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let result = owners.get(key);
    if (!result) {
      result = { jobs: new Map(), scores: new Map(), operations: new Map() };
      owners.set(key, result);
    }
    return result;
  }

  async function once<T>(context: CallContext, kind: string, key: string, input: unknown, action: () => Promise<T>): Promise<T> {
    evaluationOperationKey(key);
    const operations = owner(context).operations;
    const operation = kind + ':' + key;
    const digest = hash(input);
    const prior = operations.get(operation);
    if (prior) {
      if (prior.digest !== digest) throw requestError('EVALUATION_REQUEST_CONFLICT', 'conflict', '幂等键已用于其他请求。');
      return await prior.work as T;
    }
    const work = Promise.resolve().then(action);
    operations.set(operation, { digest, work });
    try {
      return await work;
    } catch (error) {
      operations.delete(operation);
      throw error;
    }
  }

  async function resolveTrace(context: WorkspaceContext, source: TraceSource) {
    const trace = await readTrace(context, source.traceId);
    if (source.revision !== undefined && trace.revision !== source.revision) {
      throw requestError('EVALUATION_TRACE_CHANGED', 'conflict', 'Trace 已更新，请先读取当前版本。');
    }
    return trace;
  }

  const backflow = createTraceBackflow(readTrace, datasets, undefined, selectExecutionTrace, maxDatasetBytes);

  function readJob(context: CallContext, id: string) {
    const job = owner(context).jobs.get(id);
    if (!job) throw requestError('EVALUATION_JOB_NOT_FOUND', 'not-found', '未找到该评测任务。');
    return job;
  }

  function jobStatus(job: Job): EvaluationJobStatus {
    const elapsed = now() - job.createdAt;
    const state = job.cancelled ? 'cancelled' : elapsed < 500 ? 'queued' : elapsed < 1_500 ? 'running' : 'succeeded';
    const totalCases = new Set(job.results.map(item => item.caseId)).size;
    return { id: job.id, source: job.source, ...(job.traceId && { traceId: job.traceId }),
      state, totalCases, completedCases: state === 'succeeded' ? totalCases : 0 };
  }

  function isActive(job: Job) {
    const { state } = jobStatus(job);
    return state === 'running' || state === 'queued';
  }

  async function makeJob(context: WorkspaceContext, input: EvaluationJobSpec): Promise<Job> {
    const id = 'evaluation-job-mock-' + randomUUID();
    const base = { id, createdAt: now(), cancelled: false };
    if (input.mode === 'trace_rejudge') {
      const trace = await resolveTrace(context, input.trace);
      const root = trace.spans.find(item => item.spanId === trace.rootSpanId);
      const skill = root?.attributes['skill.name'];
      const { output } = traceValues(trace);
      const evaluator = { key: 'mock:trace-result', version: '1.0.0' };
      const score = output === null ? 0 : 1;
      return { ...base, source: input.mode, traceId: trace.traceId, skillName: typeof skill === 'string' ? skill : null,
        results: [{ caseId: trace.traceId, evaluator, score, minimum: 0, maximum: 1 }] };
    }
    const dataset = await datasets.get(context, input.dataset.id, input.dataset.revision);
    if (dataset.digest !== input.dataset.digest) {
      throw requestError('EVALUATION_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
    }
    const known = new Set(dataset.cases.map(item => item.id));
    const caseIds = input.mode === 'score_only' ? input.evidence.map(item => item.caseId) : [...known];
    if (!caseIds.length || caseIds.some(caseId => !known.has(caseId))) throw invalidEvaluationRequest();
    const traceIds = input.mode === 'score_only' ? [...new Set(input.evidence.flatMap(item =>
      item.evidence.traceId ? [item.evidence.traceId] : []))] : [];
    await Promise.all(traceIds.map(traceId => resolveTrace(context, { traceId })));
    return { ...base, source: 'direct', ...(traceIds.length === 1 && { traceId: traceIds[0] }),
      skillName: dataset.targetSkill || null, results: caseIds.flatMap(caseId => input.evaluators.map(evaluator =>
        ({ caseId, evaluator, score: parseInt(hash([caseId, evaluator.key]).slice(0, 2), 16) / 255, minimum: 0, maximum: 1 }))) };
  }

  return {
    prepareTraceDraft: backflow.prepareTraceDraft,
    saveBackflow(context, input, key) {
      return once(context, 'backflow', key, input, () => backflow.saveBackflow(context, input, key));
    },
    importScores(context, scores, key) {
      return once(context, 'import', key, scores, async () => {
        const imported = Object.entries(scores);
        for (const [name, score] of imported) owner(context).scores.set(name, score);
        return { count: imported.length };
      });
    },
    submit(context, input, key) {
      return once(context, 'submit', key, input, async () => {
        const job = await makeJob(context, input);
        owner(context).jobs.set(job.id, job);
        return { id: job.id };
      });
    },
    async list(context, query) {
      return { items: [...owner(context).jobs.values()].filter(job => job.traceId === query.traceId &&
        (query.state === 'all' || isActive(job))).map(jobStatus) };
    },
    async get(context, id) {
      return jobStatus(readJob(context, id));
    },
    async cancel(context, id) {
      const job = readJob(context, id);
      if (!isActive(job)) return { state: job.cancelled ? 'cancelled' : 'already_terminal' };
      job.cancelled = true;
      return { state: 'cancelled' };
    },
    async results(context, id, page) {
      const job = readJob(context, id);
      return resultPage(jobStatus(job).state === 'succeeded' ? job.results : [], page);
    },
    async readRecord(context, id) {
      const job = readJob(context, id);
      if (jobStatus(job).state !== 'succeeded') {
        throw requestError('EVALUATION_RECORD_NOT_FOUND', 'not-found', '未找到已完成的评测记录。');
      }
      return { evaluation: { skillName: job.skillName, version: 1 } };
    },
    async stopOwnedRuns(context) {
      let abortedEvalRuns = 0;
      let cancelledEvalRows = 0;
      for (const job of owner(context).jobs.values()) {
        if (!isActive(job)) continue;
        job.cancelled = true;
        abortedEvalRuns++;
        cancelledEvalRows += job.results.length;
      }
      return { abortedEvalRuns, cancelledEvalRows };
    },
  };
}
