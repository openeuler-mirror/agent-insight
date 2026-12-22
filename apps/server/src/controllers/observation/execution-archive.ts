import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { ExecutionArchiveEntry, ExecutionArchiveService } from '../../../../../packages/core/observation/interfaces/execution-archive-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';

const listKeys = new Set(['fields', 'view', 'scope', 'query', 'executionId', 'taskId', 'status', 'limit']);
const statuses = ['evaluating', 'passed', 'failed', 'unscored'] as const;

function unsupportedFilter() {
  return new ApplicationError({ code: 'EXECUTION_ARCHIVE_FILTER_INVALID', category: 'invalid-input', safeMessage: 'Invalid execution filter.', retryable: false });
}

export function createExecutionArchiveController(service: ExecutionArchiveService, authorize: ProjectRequest, fixture?: ExecutionArchiveEntry) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/(observation-data|session|executions\/([^/]+)\/reliability)$/.exec(url.pathname);
    if (req.method !== 'GET' || !match) return false;
    const [, projectId, resource, execution] = match;
    const q = url.searchParams;
    if (resource === 'observation-data') {
      const executionId = q.get('executionId') ?? undefined;
      const taskId = q.get('taskId') ?? undefined;
      if (!fixture || (executionId && executionId !== fixture.executionId) || (taskId && taskId !== fixture.taskId) ||
          [...q.keys()].some(key => !listKeys.has(key)) ||
          (q.has('fields') && q.get('fields') !== 'light') || (q.has('view') && q.get('view') !== 'experiment') ||
          (q.has('scope') && q.get('scope') !== 'main')) return false;
      const context = await authorize(req, projectId, requestId);
      const limitText = q.get('limit');
      const limit = limitText === null ? 50 : Number(limitText);
      const statusText = q.get('status');
      const status = statuses.find(item => item === statusText);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (statusText !== null && !status)) throw unsupportedFilter();
      json(res, 200, await service.list(context, { executionId, taskId, query: q.get('query') ?? undefined, status, limit }));
      return true;
    }
    let id: string | null;
    try { id = resource === 'session' ? q.get('executionId') : decodeURIComponent(execution); }
    catch { throw unsupportedFilter(); }
    if (fixture && id !== fixture.executionId) return false;
    if (!id) throw unsupportedFilter();
    const context = await authorize(req, projectId, requestId);
    json(res, 200, resource === 'session' ? await service.session(context, id) : await service.reliability(context, id));
    return true;
  };
}
