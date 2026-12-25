import type { IncomingMessage, ServerResponse } from 'node:http';
import { datasetError } from '../../../../../packages/core/evaluation/validation/dataset-input';
import type { DatasetDraft, DatasetDraftService, DatasetService, DatasetVersion } from '../../../../../packages/core/evaluation/interfaces/dataset-service';
import type { BenchmarkDataset, BenchmarkService } from '../../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { HarborImportCatalogue } from '../../../../../packages/core/evaluation/interfaces/harbor-import';
import type { EvaluatorDescriptor, EvaluatorRegistry } from '../../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';
import { parseDatasetJsonl } from '../../../../../packages/core/evaluation/validation/dataset-jsonl';
import { json, readJsonPayload, readPayload } from '../../http/shared/project-request';
import type { ProjectRequest } from '../../http/shared/project-request';

const datasetDraftEnvelopeBytes = 1024;

function writeKey(req: IncomingMessage): string {
  const value = req.headers['idempotency-key'];
  if (typeof value === 'string') return value;
  throw datasetError('DATASET_INVALID_OPERATION_KEY', 'invalid-input', '请求须提供有效的 Idempotency-Key。');
}

async function readDataset(req: IncomingMessage, maxBytes: number, allowJsonl = false): Promise<DatasetDraft> {
  const tooLarge = () => datasetError('DATASET_PAYLOAD_TOO_LARGE', 'payload-too-large', '评测集超过大小限制。');
  if (allowJsonl && /^application\/x-ndjson(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') &&
      (!req.headers['content-encoding'] || req.headers['content-encoding'] === 'identity')) {
    const payload = await readPayload(req, maxBytes, tooLarge);
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(payload); } catch {
      throw datasetError('DATASET_INVALID_JSON', 'invalid-input', 'JSONL 须使用 UTF-8 编码。');
    }
    return parseDatasetJsonl(text);
  }
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => datasetError('DATASET_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
    tooLarge,
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as DatasetDraft;
  } catch {
    throw datasetError('DATASET_INVALID_JSON', 'invalid-input', '评测集 JSON 格式错误。');
  }
}

function draftMatch(req: IncomingMessage): string {
  const value = req.headers['if-match'];
  const match = typeof value === 'string' && /^"([A-Za-z0-9_-]{1,128})"$/.exec(value);
  if (!match) throw datasetError('DATASET_DRAFT_INVALID_REVISION', 'invalid-input', '请在 If-Match 中提供草稿版本。');
  return match[1];
}

function datasetResponse(res: ServerResponse, status: number, version: DatasetVersion | BenchmarkDataset) {
  res.setHeader('ETag', `"${version.revision}"`);
  return json(res, status, version);
}

export function createEvaluationController(service: DatasetService, config: {
  authorize: ProjectRequest;
  maxDatasetBytes: number;
  evaluators: EvaluatorRegistry;
  listCustomEvaluators?(context: WorkspaceContext): Promise<readonly EvaluatorDescriptor[]>;
  benchmark?: BenchmarkService;
  harborCatalog?: HarborImportCatalogue;
  drafts?: DatasetDraftService;
}) {
  const { maxDatasetBytes } = config;
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const catalog = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/evaluation\/benchmark\/dataset-catalog(?:\/([a-z0-9_-]{1,128})\/import)?$/.exec(url.pathname);
    if (catalog) {
      const [, projectId, id] = catalog;
      const context = await config.authorize(req, projectId, requestId);
      if (req.method === 'GET' && !id) return json(res, 200, { items: await config.harborCatalog?.catalog(context) ?? [] });
      if (req.method === 'POST' && id && config.harborCatalog) {
        await config.harborCatalog.request(context, id);
        return json(res, 202, { accepted: true });
      }
      throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    }
    const draftRoute = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/datasets\/([^/]+)\/draft(?:\/(publish))?$/.exec(url.pathname);
    if (draftRoute && config.drafts) {
      const [, projectId, id, publish] = draftRoute;
      const context = await config.authorize(req, projectId, requestId);
      if (publish && req.method === 'POST') {
        return datasetResponse(res, 200, await config.drafts.publishDraft(context, id, draftMatch(req), writeKey(req)));
      }
      if (!publish && req.method === 'GET') return json(res, 200, { draft: await config.drafts.getDraft(context, id) });
      if (!publish && req.method === 'PUT') {
        const body: unknown = await readDataset(req, maxDatasetBytes + datasetDraftEnvelopeBytes);
        if (!body || typeof body !== 'object' || !('baseRevision' in body) || typeof body.baseRevision !== 'string' ||
            !('content' in body) || Object.keys(body).length !== 2) {
          throw datasetError('DATASET_DRAFT_INVALID', 'invalid-input', '请提供草稿内容与已发布版本。');
        }
        const draft = await config.drafts.saveDraft(context, id, body.baseRevision, draftMatch(req), body.content as DatasetDraft, writeKey(req));
        return json(res, 200, { draft });
      }
      if (!publish && req.method === 'DELETE') {
        await config.drafts.discardDraft(context, id, draftMatch(req));
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
    }
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(datasets|evaluators)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    const [, projectId, resource, id] = match;
    const context = await config.authorize(req, projectId, requestId);
    if (resource === 'evaluators') {
      if (req.method === 'GET' && !id) {
        const builtin = config.evaluators.list();
        const custom = url.searchParams.get('includeCustom') === '1' ? await config.listCustomEvaluators?.(context) ?? [] : [];
        const benchmarks = url.searchParams.get('includeBenchmark') === '1' ? await config.benchmark?.listDatasets?.(context) ?? [] : [];
        return json(res, 200, { items: [...builtin, ...custom, ...benchmarks.filter(item => item.benchmark.status === 'ready').map(item => ({
          key: 'benchmark:' + item.id, version: item.revision, required: [],
          benchmarkDataset: { id: item.id, name: item.name },
        }))] });
      }
      throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    }
    if (req.method === 'GET') {
      const benchmark = config.benchmark;
      if (id) {
        const revision = url.searchParams.get('revision') ?? undefined;
        const version = benchmark && await benchmark.recognizesDataset(id, context)
          ? await benchmark.dataset(context, revision, id) : await service.get(context, id, revision);
        if (url.searchParams.get('view') === 'items' && version.datasetKind !== 'benchmark') {
          const preview = (value: unknown) => {
            const text = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
            return text.length > 600 ? text.slice(0, 600) + '…' : text;
          };
          const cases = version.cases.map(row => ({ ...row, trajectory: preview(row.trajectory),
            values: Object.fromEntries(Object.entries(row.values).map(([key, value]) =>
              [key, ['trace', 'trajectory'].includes(key.toLowerCase()) ? preview(value) : value])) }));
          return json(res, 200, { ...version, cases, itemsView: true, revisions: await service.revisions?.(context, version.id) ?? [version.revision] });
        }
        return datasetResponse(res, 200, version);
      }
      const includeGeneration = url.searchParams.get('includeGeneration') === '1';
      const cursor = url.searchParams.get('cursor') ?? undefined;
      const limit = Number(url.searchParams.get('limit') ?? 50);
      if (!benchmark || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        return json(res, 200, await service.list(context, { cursor, limit, includeGeneration }));
      }
      if (cursor && !await benchmark.recognizesDataset(cursor, context)) {
        return json(res, 200, await service.list(context, { cursor, limit, includeGeneration }));
      }
      const entries = benchmark.listDatasets ? await benchmark.listDatasets(context)
        : await benchmark.dataset(context).then(({ cases: _cases, fields: _fields, ...dataset }) => [dataset]);
      const start = cursor ? entries.findIndex(entry => entry.id === cursor) + 1 : 0;
      const items = entries.slice(start, start + limit);
      if (start + items.length < entries.length) return json(res, 200, { items, nextCursor: items.at(-1)?.id });
      const remaining = limit - items.length;
      const stored = await service.list(context, { limit: Math.max(remaining, 1), includeGeneration });
      return json(res, 200, remaining === 0
        ? { items, nextCursor: stored.items.length ? items.at(-1)?.id : undefined }
        : { items: [...items, ...stored.items], nextCursor: stored.nextCursor });
    }
    if (req.method === 'POST' && !id) {
      const key = writeKey(req);
      return datasetResponse(res, 201, await service.create(context, await readDataset(req, maxDatasetBytes, true), key));
    }
    if (req.method === 'PATCH' && id) {
      const key = writeKey(req);
      const expected = req.headers['if-match'];
      const revision = typeof expected === 'string' && /^"([1-9][0-9]*)"$/.exec(expected)?.[1];
      if (!revision) throw datasetError('DATASET_INVALID_REVISION', 'invalid-input', '请在 If-Match 中提供当前版本。');
      const body = await readDataset(req, maxDatasetBytes);
      if (url.searchParams.get('view') === 'metadata') {
        return datasetResponse(res, 200, await service.replaceGeneratedMetadata(context, id, revision, body, key));
      }
      return datasetResponse(res, 200, await service.replace(context, id, revision, body, key));
    }
    if (req.method === 'DELETE' && id) {
      if (await config.benchmark?.recognizesDataset(id, context)) {
        throw datasetError('DATASET_READ_ONLY', 'forbidden', '此评测集仅供读取。');
      }
      const match = req.headers['if-match'];
      const revision = typeof match === 'string' && /^"([1-9][0-9]*)"$/.exec(match)?.[1];
      if (match !== undefined && !revision) throw datasetError('DATASET_INVALID_REVISION', 'invalid-input', 'If-Match 版本无效。');
      await service.remove(context, id, revision || undefined);
      return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    }
    throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
  };
}
