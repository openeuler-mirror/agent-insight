import type { IncomingMessage, ServerResponse } from 'node:http';
import { datasetError, maxDatasetBytes } from '../../../../packages/core/evaluation/application/datasets';
import type { DatasetDraft, DatasetService, DatasetVersion } from '../../../../packages/core/evaluation/dataset-service';
import type { EvaluatorRegistry } from '../../../../packages/core/evaluation/evaluation-service';
import { json, readJsonPayload } from '../http/project-request';
import type { ProjectRequest } from '../http/project-request';

function writeKey(req: IncomingMessage): string {
  const value = req.headers['idempotency-key'];
  if (typeof value === 'string') return value;
  throw datasetError('DATASET_INVALID_OPERATION_KEY', 'invalid-input', '请求须提供有效的 Idempotency-Key。');
}

async function readDataset(req: IncomingMessage, maxBytes: number): Promise<DatasetDraft> {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => datasetError('DATASET_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
    tooLarge: () => datasetError('DATASET_PAYLOAD_TOO_LARGE', 'payload-too-large', '评测集超过大小限制。'),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as DatasetDraft;
  } catch {
    throw datasetError('DATASET_INVALID_JSON', 'invalid-input', '评测集 JSON 格式错误。');
  }
}

function datasetResponse(res: ServerResponse, status: number, version: DatasetVersion) {
  res.setHeader('ETag', `"${version.revision}"`);
  return json(res, status, version);
}

export function createEvaluationController(service: DatasetService, config: {
  authorize: ProjectRequest;
  maxBodyBytes: number;
  evaluators: EvaluatorRegistry;
}) {
  const maxBytes = Math.min(config.maxBodyBytes, maxDatasetBytes);
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(datasets|evaluators)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    const [, projectId, resource, id] = match;
    const context = await config.authorize(req, projectId, requestId);
    if (resource === 'evaluators') {
      if (req.method === 'GET' && !id) return json(res, 200, { items: config.evaluators.list() });
      throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    }
    if (req.method === 'GET') {
      if (id) return datasetResponse(res, 200, await service.get(context, id, url.searchParams.get('revision') ?? undefined));
      return json(res, 200, await service.list(context, {
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: Number(url.searchParams.get('limit') ?? 50),
      }));
    }
    if (req.method === 'POST' && !id) {
      const key = writeKey(req);
      return datasetResponse(res, 201, await service.create(context, await readDataset(req, maxBytes), key));
    }
    if (req.method === 'PATCH' && id) {
      const key = writeKey(req);
      const expected = req.headers['if-match'];
      const revision = typeof expected === 'string' && /^"([1-9][0-9]*)"$/.exec(expected)?.[1];
      if (!revision) throw datasetError('DATASET_INVALID_REVISION', 'invalid-input', '请在 If-Match 中提供当前版本。');
      return datasetResponse(res, 200, await service.replace(context, id, revision, await readDataset(req, maxBytes), key));
    }
    throw datasetError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
  };
}
