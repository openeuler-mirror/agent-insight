import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  invalidEvaluationRequest, parseEvaluationTraceSource, requestItems, requestObject, requestText,
} from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import { isOrdinaryExperimentId, parseExperimentRetryKey } from '../../../../../packages/core/evaluation/validation/experiment-input';
import type { AppendExperimentCase, ManagedExperimentMutationService } from '../../../../../packages/core/evaluation/interfaces/experiment-management-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationPage, readEvaluationRequest } from './evaluation-requests';

function selection(raw: unknown): AppendExperimentCase {
  const item = requestObject(raw, ['caseId', 'traceId', 'revision', 'spanId', 'executionSpanId', 'referenceOutput']);
  const parsed = parseEvaluationTraceSource({ traceId: item.traceId, revision: item.revision });
  const { executionSpanId } = item;
  if (executionSpanId !== undefined && (typeof executionSpanId !== 'string' || !/^[0-9a-f]{16}$/.test(executionSpanId))) throw invalidEvaluationRequest();
  if (!parsed.revision || typeof item.spanId !== 'string' || !/^[0-9a-f]{16}$/u.test(item.spanId) ||
    item.referenceOutput !== undefined && (typeof item.referenceOutput !== 'string' || item.referenceOutput.length > 200_000 ||
      item.referenceOutput.includes('\0'))) throw invalidEvaluationRequest();
  return { caseId: requestText(item.caseId,128), traceId: parsed.traceId, revision: parsed.revision, spanId: item.spanId,
    ...(executionSpanId && { executionSpanId }), referenceOutput: item.referenceOutput };
}

function targetId(value: string) {
  try { return requestText(decodeURIComponent(value), 128); } catch { throw invalidEvaluationRequest(); }
}

export function createManagedExperimentMutationController(
  app: ManagedExperimentMutationService, authorize: ProjectRequest, maxBytes: number,
  includesCancellations = true,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/experiments\/([^/]+)(?:\/(cases|rescan)(?:\/([^/]+))?)?$/.exec(url.pathname);
    if (!path) return false;
    const [, projectId, id, action, child] = path;
    if (includesCancellations && id === 'cancellations' && !action && req.method === 'GET') {
      json(res, 200, await app.listPending(await authorize(req, projectId, requestId), evaluationPage(url.searchParams)));
      return true;
    }
    if (!isOrdinaryExperimentId(id)) return false;
    if (req.method === 'DELETE' && (!action || action === 'cases' && child)) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, child ? await app.removeCase(context, id, targetId(child)) : await app.remove(context, id));
      return true;
    }
    if (req.method !== 'POST' || child || (action !== 'cases' && action !== 'rescan')) return false;
    const context = await authorize(req, projectId, requestId);
    const key = parseExperimentRetryKey(req.headers['idempotency-key']);
    if (action === 'rescan') {
      if (Number(req.headers['content-length']) || req.headers['transfer-encoding']) {
        const body = requestObject(await readEvaluationRequest(req, maxBytes), []);
        if (Object.keys(body).length) throw invalidEvaluationRequest();
      }
      const { added, reused } = await app.rescan(context, id, key);
      json(res, 200, { added, reused });
    } else {
      const input = requestObject(await readEvaluationRequest(req, maxBytes), ['cases']);
      json(res, 201, await app.append(context, id, requestItems(input.cases, 1, 100).map(selection), key));
    }
    return true;
  };
}
