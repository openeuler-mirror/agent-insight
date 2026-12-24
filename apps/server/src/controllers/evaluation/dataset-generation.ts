import type { IncomingMessage, ServerResponse } from 'node:http';
import { invalidEvaluationRequest, requestObject, requestText } from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { TraceDatasetGenerationConfig, TraceDatasetGenerationService } from '../../../../../packages/core/evaluation/interfaces/dataset-generation-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationRequestId, readEvaluationRequest } from './evaluation-requests';

function utcDate(value: unknown) {
  const raw = requestText(value);
  if (!raw.endsWith('Z') || !Number.isFinite(Date.parse(raw))) throw invalidEvaluationRequest();
  return new Date(raw).toISOString();
}

function range(fromValue: unknown, toValue: unknown) {
  const from = fromValue === undefined ? undefined : utcDate(fromValue);
  const to = toValue === undefined ? undefined : utcDate(toValue);
  if (from && to && from >= to) throw invalidEvaluationRequest();
  return { from, to };
}

function parseGenerationConfig(value: unknown): TraceDatasetGenerationConfig {
  const row = requestObject(value, ['name', 'description', 'platform', 'agentKey', 'from', 'to', 'limit', 'requestId']);
  const { from, to } = range(row.from, row.to);
  const { description, limit, requestId } = row;
  if (!from || !to || typeof description !== 'string' || description.length > 200 ||
      typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500 ||
      typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
    throw invalidEvaluationRequest();
  }
  return { from, to, name: requestText(row.name, 50), description, platform: requestText(row.platform),
    agentKey: requestText(row.agentKey), limit, requestId };
}

export function createDatasetGenerationController(app: TraceDatasetGenerationService, authorize: ProjectRequest, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/datasets\/(.+)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route] = match;
    const command = req.method + ' ' + route;
    if (command === 'GET generation-options') {
      const context = await authorize(req, projectId, requestId);
      const p = url.searchParams;
      const platform = p.get('platform');
      json(res, 200, await app.options(context, range(p.get('from') ?? undefined, p.get('to') ?? undefined), platform ?? undefined));
      return true;
    }
    if (command === 'POST trace-generation') {
      const context = await authorize(req, projectId, requestId);
      json(res, 202, await app.start(context, parseGenerationConfig(await readEvaluationRequest(req, maxBytes))));
      return true;
    }
    const deletion = /^deletions\/([^/]+)$/.exec(route);
    if (req.method === 'GET' && deletion) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, await app.readDeletion(context, evaluationRequestId(deletion[1])));
      return true;
    }
    const dataset = /^([^/]+)(?:\/(generation(?:\/cancel)?))?$/.exec(route);
    if (!dataset) return false;
    const action = req.method + ' ' + (dataset[2] ?? 'dataset');
    if (!['GET generation', 'DELETE generation', 'POST generation/cancel', 'DELETE dataset'].includes(action)) return false;
    const datasetId = evaluationRequestId(dataset[1]);
    const context = await authorize(req, projectId, requestId);
    if (action === 'DELETE dataset' && !await app.recognizesDataset(context, datasetId)) return false;
    switch (action) {
      case 'GET generation': json(res, 200, await app.progress(context, datasetId)); break;
      case 'DELETE generation':
        await app.releaseSummary(context, datasetId);
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        break;
      default: {
        const match = req.headers['if-match'];
        const revision = typeof match === 'string' && /^"([1-9][0-9]{0,18})"$/.exec(match)?.[1];
        if (match !== undefined && !revision) throw invalidEvaluationRequest();
        const result = action === 'POST generation/cancel' ? await app.cancel(context, datasetId) : await app.delete(context, datasetId, revision || undefined);
        if (result) json(res, 202, result);
        else res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
    }
    return true;
  };
}
