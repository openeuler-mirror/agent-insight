import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  evaluationOperationKey, evaluationTraceId, invalidEvaluationRequest, parseBackflow, parseEvaluationJob,
  parseEvaluationScores, parseTraceBackflowSource, requestError, requestText,
} from '../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { EvaluationPageQuery, EvaluationRequestService } from '../../../../packages/core/evaluation/interfaces/evaluation-requests-service';
import { json, readJsonPayload, type ProjectRequest } from '../http/project-request';

const maxBackflowBodyBytes = 64 * 1024 ** 2;

export async function readEvaluationRequest(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => requestError('EVALUATION_REQUEST_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
    tooLarge: () => requestError('EVALUATION_REQUEST_TOO_LARGE', 'payload-too-large', '评测请求超过大小限制。'),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw invalidEvaluationRequest();
  }
}

export function evaluationRequestId(value: string) {
  try {
    const id = decodeURIComponent(value);
    if (id.includes('/')) throw invalidEvaluationRequest();
    return requestText(id);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw invalidEvaluationRequest();
  }
}

export function evaluationPage(params: URLSearchParams): EvaluationPageQuery {
  const rawLimit = params.get('limit') ?? '50';
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 200) throw invalidEvaluationRequest();
  const rawCursor = params.get('cursor');
  return { limit, ...(rawCursor !== null && { cursor: requestText(rawCursor) }) };
}

export function createTraceBackflowController(service: Pick<EvaluationRequestService, 'prepareTraceDraft' | 'saveBackflow'>,
  authorize: ProjectRequest, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/datasets\/(trace-drafts|backflow)$/.exec(url.pathname);
    if (req.method !== 'POST' || !match) return false;
    const context = await authorize(req, match[1], requestId);
    if (match[2] === 'trace-drafts') {
      json(res, 200, await service.prepareTraceDraft(context, parseTraceBackflowSource(await readEvaluationRequest(req, maxBytes))));
    } else {
      const key = evaluationOperationKey(req.headers['idempotency-key']);
      json(res, 200, await service.saveBackflow(context, parseBackflow(await readEvaluationRequest(req, maxBackflowBodyBytes)), key));
    }
    return true;
  };
}

export function createExternalScoreImportsController(service: Pick<EvaluationRequestService, 'importScores'>,
  authorize: ProjectRequest, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/result-imports$/.exec(url.pathname);
    if (req.method !== 'POST' || !match) return false;
    const context = await authorize(req, match[1], requestId);
    const key = evaluationOperationKey(req.headers['idempotency-key']);
    json(res, 200, await service.importScores(context, parseEvaluationScores(await readEvaluationRequest(req, maxBytes)), key));
    return true;
  };
}

export function createEvaluationRecordController(service: Pick<EvaluationRequestService, 'readRecord'>,
  authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/evaluations\/([^/]+)$/.exec(url.pathname);
    if (req.method !== 'GET' || !match) return false;
    const context = await authorize(req, match[1], requestId);
    json(res, 200, await service.readRecord(context, evaluationRequestId(match[2])));
    return true;
  };
}

export function createEvaluationRequestsController(app: EvaluationRequestService, authorize: ProjectRequest, maxBytes: number,
  recognizesJob = (id: string) => id.startsWith('evaluation-job-mock-')) {
  const backflow = createTraceBackflowController(app, authorize, maxBytes);
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (await backflow(req, res, url, requestId)) return true;
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(.+)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route] = match;
    const operation = req.method + ' ' + route;
    const key = () => evaluationOperationKey(req.headers['idempotency-key']);
    if (['POST result-imports', 'POST jobs', 'GET jobs'].includes(operation)) {
      const context = await authorize(req, projectId, requestId);
      if (operation === 'POST result-imports') {
        const idempotency = key();
        json(res, 200, await app.importScores(context, parseEvaluationScores(await readEvaluationRequest(req, maxBytes)), idempotency));
      } else if (operation === 'POST jobs') {
        const idempotency = key();
        json(res, 202, await app.submit(context, parseEvaluationJob(await readEvaluationRequest(req, maxBytes)), idempotency));
      } else {
        const state = url.searchParams.get('state') ?? 'active';
        if (state !== 'active' && state !== 'all') throw invalidEvaluationRequest();
        json(res, 200, await app.list(context, { state, traceId: evaluationTraceId(url.searchParams.get('traceId')) }));
      }
      return true;
    }
    const path = /^(jobs|evaluations)\/([^/]+)(?:\/(results|cancellation))?$/.exec(route);
    if (!path) return false;
    const [, resource, segment, suffix] = path;
    const action = req.method + ' ' + resource + (suffix ? '/' + suffix : '');
    if (!['GET jobs', 'GET jobs/results', 'PUT jobs/cancellation', 'GET evaluations'].includes(action)) return false;
    const id = evaluationRequestId(segment);
    if (!recognizesJob(id)) return false;
    const context = await authorize(req, projectId, requestId);
    switch (action) {
      case 'GET jobs': json(res, 200, await app.get(context, id)); break;
      case 'GET jobs/results': json(res, 200, await app.results(context, id, evaluationPage(url.searchParams))); break;
      case 'PUT jobs/cancellation': json(res, 200, await app.cancel(context, id)); break;
      case 'GET evaluations': json(res, 200, await app.readRecord(context, id)); break;
    }
    return true;
  };
}
