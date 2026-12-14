import { createHash, randomUUID } from 'node:crypto';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationService, ObservationTraceSummary } from '../../observation/interfaces/trace-service';
import { validateDatasetMetadata } from '../validation/dataset-input';
import { requestError } from '../validation/evaluation-request-input';
import { traceValues } from '../application/evaluation-requests';
import type { DatasetDeletion, DatasetGenerationProgress, GenerationWindow, TraceDatasetGenerationConfig, TraceDatasetGenerationService } from '../interfaces/dataset-generation-service';
import type { DatasetCase, DatasetService, DatasetVersion } from '../interfaces/dataset-service';

interface GenerationRow {
  dataset: DatasetVersion;
  readonly priorVersions: Map<string, DatasetVersion>;
  readonly config: TraceDatasetGenerationConfig;
  readonly jobId: string;
  readonly createdAt: number;
  readonly summary: DatasetGenerationProgress['summary'];
  readonly error: DatasetGenerationProgress['error'];
  hiddenSummary: boolean;
  deletionId?: string;
}

const states = ['queued', 'read', 'dedup', 'stratify', 'sample', 'convert', 'save'] as const;
const provider = 'otlp';
const notFound = () => requestError('DATASET_GENERATION_NOT_FOUND', 'not-found', '未找到模拟评测集或生成任务。');
const conflict = () => requestError('DATASET_GENERATION_CONFLICT', 'conflict', '当前生成任务状态与操作不匹配。');

export function createDatasetGenerationMock({
  datasets, listTraces, readTrace, reporter, now = Date.now,
}: {
  datasets: DatasetService;
  listTraces: ObservationService['listTraces'];
  readTrace: ObservationService['getTraceDetail'];
  reporter?: ErrorReporter;
  now?: () => number;
}): TraceDatasetGenerationService {
  const owners = new Map<string, Map<string, GenerationRow>>();
  const allIds = new Set<string>();
  const deletions = new Map<string, { owner: string; readyAt: number }>();
  const metadataOperations = new Map<string, { fingerprint: string; version: DatasetVersion }>();
  const pending = new Map<string, { fingerprint: string; task: Promise<{ datasetId: string; jobId: string }> }>();
  const ownerKey = (context: WorkspaceContext) => JSON.stringify([context.workspaceId, context.projectId, context.principalId]);
  function rows(context: WorkspaceContext) {
    const key = ownerKey(context);
    let map = owners.get(key);
    if (!map) {
      map = new Map();
      owners.set(key, map);
    }
    return map;
  }

  function row(context: WorkspaceContext, id: string): GenerationRow {
    const item = rows(context).get(id);
    if (!item) throw notFound();
    return item;
  }

  const agent = (trace: ObservationTraceSummary) => trace.agentName || 'observed-agent';
  async function available(context: WorkspaceContext, { from, to }: GenerationWindow) {
    const found: ObservationTraceSummary[] = [];
    let cursor = '';
    for (let iteration = 0; iteration < 3; iteration++) {
      const page = await listTraces(context, { cursor, limit: 200 });
      found.push(...page.items.filter(trace => (!from || trace.startedAt >= from) && (!to || trace.startedAt <= to)));
      if (!page.nextCursor || page.nextCursor === cursor) break;
      cursor = page.nextCursor;
    }
    return found;
  }

  function status(item: GenerationRow): DatasetGenerationProgress {
    if (item.deletionId) throw notFound();
    const step = Math.min(states.length - 1, Math.max(0, Math.floor((now() - item.createdAt) / 200)));
    const finished = now() - item.createdAt >= states.length * 200;
    const result = finished ? item.error ? 'failed' : 'published' : 'generating';
    return {
      datasetId: item.dataset.id, jobId: item.jobId, status: result,
      stage: finished ? item.error ? 'failed' : 'complete' : states[step], stageIndex: step, totalStages: states.length,
      generatedCount: result === 'published' ? item.dataset.caseCount : 0,
      summary: result === 'published' && !item.hiddenSummary ? item.summary : null,
      error: result === 'failed' ? item.error : null, generationConfig: item.config,
      canCancel: result === 'generating', canReturn: true, canFinish: result === 'published',
    };
  }

  async function build(context: WorkspaceContext, config: TraceDatasetGenerationConfig) {
    const datasetId = randomUUID();
    const jobId = randomUUID();
    const traces = (await available(context, config)).filter(trace => agent(trace) === config.agentKey);
    const cases: DatasetCase[] = [];
    const fingerprints = new Set<string>();
    let empty = 0;
    let duplicateCount = 0;
    for (const source of traces.slice(0, config.limit)) {
      const { input, output } = traceValues(await readTrace(context, source.traceId));
      if (output === null) {
        empty++;
        continue;
      }
      const raw = typeof output === 'string' ? output : JSON.stringify(output);
      const text = typeof input === 'string' ? input : JSON.stringify(input);
      const fingerprint = createHash('sha256').update(JSON.stringify([text, raw])).digest('hex');
      if (fingerprints.has(fingerprint)) {
        duplicateCount++;
        continue;
      }
      fingerprints.add(fingerprint);
      cases.push({ id: source.traceId, input: text.slice(0, 200_000), expectedOutput: raw.slice(0, 200_000),
        evaluationFocus: '', trajectory: '', tags: [], values: {} });
    }
    const time = new Date(now()).toISOString();
    const dataset: DatasetVersion = {
      id: datasetId, revision: '1', digest: 'sha256:' + createHash('sha256').update(JSON.stringify(cases)).digest('hex'),
      name: config.name, description: config.description, targetAgent: config.agentKey, targetSkill: '', tags: [],
      datasetKind: 'ideal_output' as const, fields: [], cases, caseCount: cases.length, createdAt: time, updatedAt: time,
      generationSource: 'trace', readOnly: true,
    };
    const summary = { version: 1 as const, sourceTraces: traces.length,
      retainedTraces: cases.length, candidateCount: Math.min(traces.length, config.limit) - empty,
      duplicateCount, sampledOutCount: Math.max(0, traces.length - config.limit),
      exclusions: empty ? [{ code: 'TRACE_OUTPUT_MISSING', traceCount: empty, turnCount: empty }] : [] };
    const code = 'DATA_GENERATION_NO_CASES';
    const message = '所选 Trace 没有可用输出。';
    const failure = cases.length ? undefined : reporter?.capture(requestError(code, 'invalid-content', message),
      { requestId: context.requestId, module: 'evaluation', jobId }).response;
    const error = cases.length ? null : { code, message, requestId: context.requestId, errorId: failure?.error_id ?? randomUUID() };
    allIds.add(datasetId);
    rows(context).set(datasetId, { dataset, priorVersions: new Map(), config, jobId, createdAt: now(), summary, error, hiddenSummary: false });
    return { datasetId, jobId };
  }

  function deleteRow(context: WorkspaceContext, item: GenerationRow): DatasetDeletion | undefined {
    if (item.deletionId) return undefined;
    const deletionId = randomUUID();
    item.deletionId = deletionId;
    deletions.set(deletionId, { owner: ownerKey(context), readyAt: now() + 300 });
    return { deletionId, status: 'deleting' };
  }

  const overlay: DatasetService = {
    ...datasets,
    async get(context, id, revision) {
      if (!allIds.has(id)) return datasets.get(context, id, revision);
      const item = row(context, id);
      if (item.deletionId) throw notFound();
      if (status(item).status !== 'published') throw conflict();
      const selected = revision && revision !== item.dataset.revision ? item.priorVersions.get(revision) : item.dataset;
      if (!selected) throw notFound();
      return structuredClone(selected);
    },
    async list(context, { cursor, limit }) {
      const base = await datasets.list(context, { cursor, limit });
      const generated = [...rows(context).values()].filter(item => !item.deletionId && status(item).status === 'published' &&
        (!cursor || item.dataset.id > cursor)).map(({ dataset: { cases: _cases, fields: _fields, ...item } }) => item);
      const combined = [...base.items, ...generated].sort((a, b) => a.id.localeCompare(b.id));
      const items = combined.slice(0, limit);
      return { items, ...(combined.length > limit || base.nextCursor ? { nextCursor: items.at(-1)?.id } : {}) };
    },
    async replaceGeneratedMetadata(context, id, revision, value, key) {
      if (!allIds.has(id)) return datasets.replaceGeneratedMetadata(context, id, revision, value, key);
      const metadata = validateDatasetMetadata(value);
      const item = row(context, id);
      if (status(item).status !== 'published') throw conflict();
      const operation = JSON.stringify([ownerKey(context), key]);
      const fingerprint = JSON.stringify([id, revision, metadata]);
      const previous = metadataOperations.get(operation);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw requestError('DATASET_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他评测集请求。');
        return structuredClone(previous.version);
      }
      const current = item.dataset;
      if (current.revision !== revision) {
        throw requestError('DATASET_REVISION_CONFLICT', 'conflict', '评测集已更新，请重新加载后再编辑。');
      }
      const description = metadata.description ?? current.description;
      const saved = { ...current, revision: String(BigInt(revision) + 1n), name: metadata.name, description, updatedAt: new Date(now()).toISOString(),
        digest: 'sha256:' + createHash('sha256').update(JSON.stringify([current.digest, metadata.name, description])).digest('hex') };
      item.priorVersions.set(revision, current);
      item.dataset = saved;
      metadataOperations.set(operation, { fingerprint, version: saved });
      return structuredClone(saved);
    },
    async replace(context, id, revision, doc, key) {
      if (allIds.has(id)) throw requestError('DATASET_GENERATION_READ_ONLY', 'conflict', '生成的模拟评测集仅供读取。');
      return datasets.replace(context, id, revision, doc, key);
    },
  };

  return {
    datasets: overlay,
    recognizesDataset: (_context, id) => allIds.has(id),
    async options(context, window, platform) {
      const counts = new Map<string, number>();
      if (!platform || platform === provider) for (const trace of await available(context, window)) {
        const key = agent(trace);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return { platforms: [{ id: provider, label: 'OpenTelemetry' }],
        agents: [...counts].map(([agentKey, traceCount]) => ({ agentKey, name: agentKey, traceCount })) };
    },
    async start(context, config) {
      if (config.platform !== provider) throw requestError('DATASET_GENERATION_PLATFORM_UNKNOWN', 'invalid-input', '未找到所选 Trace 来源。');
      const key = JSON.stringify([ownerKey(context), config.requestId]);
      const fingerprint = JSON.stringify(config);
      const previous = pending.get(key);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw conflict();
        return previous.task;
      }
      const task = build(context, config);
      pending.set(key, { fingerprint, task });
      try {
        return await task;
      } catch (error) {
        pending.delete(key);
        throw error;
      }
    },
    async progress(context, id) {
      return status(row(context, id));
    },
    async releaseSummary(context, id) {
      const item = row(context, id);
      if (status(item).status !== 'published') throw conflict();
      item.hiddenSummary = true;
    },
    async cancel(context, id) {
      const item = row(context, id);
      if (item.deletionId) return;
      if (!status(item).canCancel) throw conflict();
      return deleteRow(context, item);
    },
    async delete(context, id) {
      return deleteRow(context, row(context, id));
    },
    async readDeletion(context, id) {
      const found = deletions.get(id);
      if (!found || found.owner !== ownerKey(context)) throw notFound();
      return { deletionId: id, status: found.readyAt <= now() ? 'deleted' : 'deleting' };
    },
  };
}
