import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  evaluationOperationKey, invalidEvaluationRequest, requestItems, requestObject, requestText,
} from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import type { SpecializedEvaluationService, TriggerCaseDraft } from '../../../../../packages/core/evaluation/interfaces/specialized-evaluation-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationRequestId, readEvaluationRequest } from './evaluation-requests';

function integer(value: unknown, max = Number.MAX_SAFE_INTEGER, min = 1) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw invalidEvaluationRequest();
  return value;
}

function optionalText(value: unknown, max = 256) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw invalidEvaluationRequest();
  return value;
}

function items(value: unknown, min: number): TriggerCaseDraft[] {
  return requestItems(value, min, 1000).map(item => {
    const row = requestObject(item, ['id', 'query', 'shouldTrigger', 'rationale', 'source']);
    const source = row.source;
    if (typeof row.shouldTrigger !== 'boolean' || (source !== undefined && source !== 'llm-draft' &&
        source !== 'user-added' && source !== 'user-edited' && source !== 'trace-mined')) throw invalidEvaluationRequest();
    return { id: row.id === undefined ? undefined : requestText(row.id), query: requestText(row.query, 20_000),
      shouldTrigger: row.shouldTrigger, rationale: optionalText(row.rationale, 20_000), source };
  });
}

export function createSpecializedEvaluationController(app: SpecializedEvaluationService, authorize: ProjectRequest, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/(.+)$/.exec(url.pathname);
    if (!path) return false;
    const [, projectId, rest] = path;
    const key = () => evaluationOperationKey(req.headers['idempotency-key']);
    const staticMatch = /^skills\/([^/]+)\/versions\/([^/]+)\/(evaluation-summary|evaluate)$/.exec(rest);
    if (staticMatch) {
      const operation = req.method + ' ' + staticMatch[3];
      if (operation !== 'GET evaluation-summary' && operation !== 'POST evaluate') return false;
      const context = await authorize(req, projectId, requestId);
      const name = evaluationRequestId(staticMatch[1]);
      const version = integer(Number(staticMatch[2]));
      json(res, 200, operation === 'GET evaluation-summary'
        ? await app.readStatic(context, name, version) : await app.runStatic(context, name, version, key()));
      return true;
    }
    const match = /^skill-eval\/trigger\/([^/]+)(?:\/(runs|run|upload|draft|run\/([^/]+)\/cancel))?$/.exec(rest);
    if (!match) return false;
    const command = req.method + ' ' + (match[3] ? 'cancel' : match[2] ?? 'set');
    if (!['GET set', 'POST set', 'DELETE set', 'GET runs', 'POST draft', 'POST upload', 'POST run', 'POST cancel'].includes(command)) return false;
    const context = await authorize(req, projectId, requestId);
    const name = evaluationRequestId(match[1]);
    const body = () => readEvaluationRequest(req, maxBytes);
    switch (command) {
      case 'GET set':
        json(res, 200, await app.readTriggerSets(context, name, url.searchParams.get('versionId') ?? undefined));
        break;
      case 'POST set': {
        const row = requestObject(await body(), ['versionId', 'description', 'items']);
        const set = await app.saveTriggerSet(context, name, { versionId: row.versionId === undefined ? undefined : requestText(row.versionId),
          description: optionalText(row.description, 2000), items: items(row.items, 0) }, key());
        json(res, 200, { set });
        break;
      }
      case 'DELETE set':
        await app.deleteTriggerSets(context, name);
        json(res, 200, { success: true });
        break;
      case 'GET runs': {
        const params = url.searchParams;
        const version = params.has('skillVersion') ? integer(Number(params.get('skillVersion'))) : undefined;
        const limit = params.has('limit') ? integer(Number(params.get('limit')), 50) : undefined;
        json(res, 200, { runs: await app.listTriggerRuns(context, name, version, limit) });
        break;
      }
      case 'POST draft': {
        const { modelConfigId } = requestObject(await body(), ['modelConfigId']);
        json(res, 202, { set: await app.draftTriggerSet(context, name, modelConfigId === undefined ? undefined : requestText(modelConfigId), key()) });
        break;
      }
      case 'POST upload': {
        const row = requestObject(await body(), ['items', 'note']);
        json(res, 201, { set: await app.uploadTriggerSet(context, name, items(row.items, 1), optionalText(row.note, 200), key()) });
        break;
      }
      case 'POST run': {
        const row = requestObject(await body(), ['skillVersion', 'triggerSetId', 'runsPerQuery', 'triggerThreshold', 'timeoutMs', 'concurrency', 'modelConfigId']);
        const threshold = row.triggerThreshold;
        if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw invalidEvaluationRequest();
        const run = await app.startTrigger(context, name, { skillVersion: integer(row.skillVersion), triggerSetId: requestText(row.triggerSetId),
          runsPerQuery: integer(row.runsPerQuery, 10), triggerThreshold: threshold,
          timeoutMs: row.timeoutMs === undefined ? undefined : integer(row.timeoutMs, 300_000, 5000),
          concurrency: row.concurrency === undefined ? undefined : integer(row.concurrency, 10),
          modelConfigId: row.modelConfigId === undefined ? undefined : requestText(row.modelConfigId) }, key());
        json(res, 202, { run });
        break;
      }
      case 'POST cancel': json(res, 200, { run: await app.cancelTrigger(context, name, evaluationRequestId(match[3])) }); break;
    }
    return true;
  };
}
