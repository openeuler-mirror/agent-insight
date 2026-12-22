import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  evaluationOperationKey, evaluationTraceId, invalidEvaluationRequest, requestItems, requestObject, requestText,
} from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { EvaluationBatchCommand, EvaluationBatchConfig, EvaluationBatchService } from '../../../../../packages/core/evaluation/interfaces/evaluation-batch-service';
import { maxRecordedBatchText } from '../../../../../packages/core/evaluation/interfaces/evaluation-batch-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationRequestId, readEvaluationRequest } from './evaluation-requests';

function parseBatchConfig(value: unknown): EvaluationBatchConfig {
  const row = requestObject(value);
  const evaluators = requestItems(row.evaluators, 1, 100).map(value => {
    const ref = requestObject(value, ['key', 'version']);
    return { key: requestText(ref.key), version: requestText(ref.version) };
  });
  if (row.sourceMode === 'trace') {
    requestObject(value, ['sourceMode', 'evaluators']);
    return { sourceMode: 'trace', evaluators };
  }
  if (row.sourceMode !== 'dataset' || typeof row.autoEval !== 'boolean') throw invalidEvaluationRequest();
  requestObject(value, ['sourceMode', 'evaluators', 'autoEval', 'dataset', 'executionTarget']);
  const dataset = requestObject(row.dataset, ['id', 'revision', 'digest']);
  return { sourceMode: 'dataset', evaluators, autoEval: row.autoEval, executionTarget: requestText(row.executionTarget),
    dataset: {id: requestText(dataset.id), revision: requestText(dataset.revision), digest: requestText(dataset.digest)} };
}

function parseCommand(value: unknown): EvaluationBatchCommand {
  const row = requestObject(value);
  const { action } = row;
  if (action === 'abort') {
    requestObject(value, ['action']);
    return { action };
  }
  if (action === 'evaluate') {
    requestObject(value, ['action', 'traces']);
    return { action, traces: requestItems(row.traces, 1, 100).map(value => {
      const item = requestObject(value, ['traceId', 'revision', 'reference']);
      const revision = requestText(item.revision);
      if (!/^[0-9a-f]{64}$/u.test(revision)) throw invalidEvaluationRequest();
      const reference = item.reference === undefined ? undefined : requestText(item.reference, maxRecordedBatchText);
      return { traceId: evaluationTraceId(item.traceId), revision, ...(reference !== undefined && { reference }) };
    }) };
  }
  if (action !== 'start' && action !== 'retry-execute' && action !== 'retry-evaluate') throw invalidEvaluationRequest();
  requestObject(value, ['action', 'caseIds']);
  const caseIds = requestItems(row.caseIds, 1, action === 'start' ? 100 : 1).map(value => requestText(value));
  if (new Set(caseIds).size !== caseIds.length) throw invalidEvaluationRequest();
  return { action, caseIds };
}

export function createEvaluationBatchController(app: EvaluationBatchService, authorize: ProjectRequest, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/diagnosis\/(batch-tasks|debug-tasks)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!path) return false;
    const [, projectId, kind, rawId] = path;
    if (kind === 'debug-tasks') {
      if (req.method !== 'GET' || rawId || url.searchParams.get('kind') !== 'batch') return false;
      const context = await authorize(req, projectId, requestId);
      json(res, 200, { items: await app.list(context) });
      return true;
    }
    const method = req.method;
    if (rawId && !['GET', 'PATCH', 'POST'].includes(method ?? '') || !rawId && method !== 'POST') return false;
    const context = await authorize(req, projectId, requestId);
    const key = () => evaluationOperationKey(req.headers['idempotency-key']);
    const body = () => readEvaluationRequest(req, maxBytes);
    if (!rawId) {
      const { taskName, config } = requestObject(await body(), ['taskName', 'config']);
      json(res, 201, await app.create(context, requestText(taskName, 120), parseBatchConfig(config), key()));
      return true;
    }
    const id = evaluationRequestId(rawId);
    if (method === 'GET') json(res, 200, await app.read(context, id));
    else if (method === 'PATCH') {
      const { taskName } = requestObject(await body(), ['taskName']);
      json(res, 200, await app.rename(context, id, requestText(taskName, 120)));
    } else json(res, 202, await app.run(context, id, parseCommand(await body()), key()));
    return true;
  };
}
