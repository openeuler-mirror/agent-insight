import type { IncomingMessage, ServerResponse } from 'node:http';
import { observationError, observationQueryInvalid } from '../../../../../packages/core/observation/validation/observation-errors';
import { parseObservedExecutionQuery, readDate, readOption } from '../../http/modules/observation/observation-query';
import { traceFacetColumns, type ExecutionPatch, type ExecutionSelector, type ObservationBrowserService } from '../../../../../packages/core/observation/interfaces/observation-browser-service';
import type { ObservationValue } from '../../../../../packages/core/observation/interfaces/trace-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

const invalidRecord = () => observationError('OBSERVATION_RECORD_INVALID', 'invalid-input', 'Provide a valid execution selector and update.');

function selectRecord(data: Record<string, unknown>, byText = false): ExecutionSelector {
  const { executionId, taskId, timestamp, framework, query } = data;
  if (typeof executionId === 'string' && executionId.trim() && taskId === undefined) return { executionId };
  if (typeof taskId === 'string' && taskId.trim() && executionId === undefined) return { taskId };
  if (byText && executionId === undefined && taskId === undefined && typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) &&
      typeof framework === 'string' && framework.trim() && typeof query === 'string') return { timestamp, framework, query };
  throw invalidRecord();
}

function patchOf(data: Record<string, unknown>): ExecutionPatch {
  const fields = ['query', 'label', 'finalResult', 'userFeedback'].filter(key => Object.hasOwn(data, key));
  if (fields.length !== 1) throw invalidRecord();
  if (fields[0] === 'query' && typeof data.query === 'string' && data.query.trim()) return { query: data.query };
  if (fields[0] === 'label' && typeof data.label === 'string') return { label: data.label };
  if (fields[0] === 'finalResult' && typeof data.finalResult === 'string') return { finalResult: data.finalResult };
  if (fields[0] === 'userFeedback') return { userFeedback: data.userFeedback as ObservationValue };
  throw invalidRecord();
}

export function createObservationBrowserController(service: ObservationBrowserService, authorize: ProjectRequest, maxBodyBytes: number, canViewAllTraces = (_principalId: string) => false) {
  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    const bytes = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => observationError('OBSERVATION_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a JSON request body.'),
      tooLarge: () => observationError('OBSERVATION_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The observation request exceeds the size limit.'),
    });
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalidRecord(); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidRecord();
    return parsed as Record<string, unknown>;
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/(observation-data|data|agents(?:\/([A-Za-z0-9_-]+))?|dashboard\/stats|fleet\/(?:trends|breakdowns|reliability|agent)|task-stats|version-analysis\/(?:compare|tags\/([^/]+)\/traces))$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route, agentId, versionTag] = match;
    const methods = route === 'data' ? ['PATCH', 'DELETE'] : agentId ? ['DELETE'] : ['GET'];
    if (!req.method || !methods.includes(req.method)) return false;
    const context = await authorize(req, projectId, requestId);
    const q = url.searchParams;
    const optional = (key: string) => q.get(key) || undefined;
    switch (route) {
      case 'observation-data': {
        const query = parseObservedExecutionQuery(q);
        const summary = readOption(q.get('summary'), ['statistics']);
        const facet = readOption(q.get('facet'), ['values']);
        if (facet) {
          const column = readOption(q.get('column'), traceFacetColumns);
          if (!column || summary) throw observationQueryInvalid();
          json(res, 200, { values: await service.listTraceFacetValues(context, query, column) });
        } else if (summary === 'statistics') {
          const withOptions = readOption(q.get('includeFilterOptions'), ['true', 'false']) === 'true';
          const result = await service.getTraceListStatistics(context, query, withOptions);
          const { filterOptions } = result;
          if (filterOptions && !canViewAllTraces(context.principalId)) {
            const { users: _users, ...visible } = filterOptions;
            json(res, 200, { ...result, filterOptions: visible });
          } else json(res, 200, result);
        } else json(res, 200, await service.listExecutions(context, query));
        break;
      }
      case 'data': {
        const data = await body(req);
        if (req.method === 'DELETE') json(res, 200, { success: true, count: await service.deleteExecutions(context, selectRecord(data, true)) });
        else json(res, 200, { success: true, message: 'Record updated.',
          record: await service.updateExecution(context, selectRecord(data), patchOf(data)) });
        break;
      }
      case 'agents': {
        const from = readDate(q.get('from'));
        const to = readDate(q.get('to'));
        if (from !== undefined && to !== undefined && from >= to) throw observationQueryInvalid();
        json(res, 200, await service.listAgents(context, {
          from: optional('from'), to: optional('to'), platform: optional('platform'), cursor: optional('cursor'),
          agentType: readOption(q.get('agentType'), ['main', 'subagent']),
          agentOwnership: readOption(q.get('agentOwnership'), ['user', 'system']),
          sort: readOption(q.get('sort'), ['lastExecutedDesc', 'lastExecutedAsc', 'platformAsc', 'nameAsc']),
        }));
        break;
      }
      case 'dashboard/stats': json(res, 200, await service.getDashboard(context, {
        platform: optional('platform'), agentOwnership: readOption(q.get('agentOwnership'), ['all', 'user', 'system']),
      })); break;
      case 'task-stats': {
        const taskId = optional('taskId');
        if (!taskId) throw observationQueryInvalid();
        json(res, 200, await service.getTaskStats(context, taskId, optional('framework')));
        break;
      }
      default: {
        if (agentId) {
          json(res, 200, { deletedTraces: await service.deleteAgent(context, agentId) });
          break;
        }
        if (route.startsWith('version-analysis/')) {
          const from = readDate(q.get('from'));
          const to = readDate(q.get('to'));
          if (from !== undefined && to !== undefined && from >= to) throw observationQueryInvalid();
          const query = { from, to, scope: readOption(q.get('scope'), ['main', 'subagent'] as const), agent: optional('agent'), framework: optional('framework'), questionKey: optional('questionKey') };
          const limit = Number(q.get('limit') ?? '100');
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw observationQueryInvalid();
          if (versionTag) {
            let id: string;
            try { id = decodeURIComponent(versionTag); } catch { throw observationQueryInvalid(); }
            json(res, 200, await service.listVersionTraces(context, id, query, limit));
          } else json(res, 200, await service.compareVersions(context, query));
          break;
        }
        const window = readOption(q.get('window'), ['1d', '1w', '1m']) ?? '1d';
        if (route === 'fleet/trends') json(res, 200, await service.getFleetTrends(context, window));
        else if (route === 'fleet/breakdowns') json(res, 200, await service.getFleetBreakdowns(context, window));
        else if (route === 'fleet/reliability') json(res, 200, await service.getFleetReliability(context, window, {
          platform: optional('platform'), agent: optional('agent'),
        }));
        else {
          const name = optional('name');
          if (!name) throw observationQueryInvalid();
          json(res, 200, await service.getFleetAgent(context, window, name));
        }
      }
    }
    return true;
  };
}
