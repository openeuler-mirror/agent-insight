import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import type { UsageEvent, UsageRange, UsageService } from '../../../../../../packages/core/foundation/usage/usage-service';
import { json, readJsonBody, type ProjectRequest } from '../../../http/shared/project-request';

function invalid(): never {
  throw new ApplicationError({ code: 'USAGE_INPUT_INVALID', category: 'invalid-input', safeMessage: 'Invalid usage request.', retryable: false });
}
function key(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{1,64}$/.test(value)) invalid();
  return value;
}
function range(value: string | null): UsageRange {
  if (value === null) return '7';
  if (value === '7' || value === '30' || value === '90' || value === 'all') return value;
  return invalid();
}
function events(body: unknown): UsageEvent[] {
  if (!body || typeof body !== 'object' || !('events' in body) || !Array.isArray(body.events) || body.events.length > 50) invalid();
  return body.events.map(value => {
    if (!value || typeof value !== 'object') invalid();
    const { eventId, featureKey, eventKey, occurredAt } = value as Record<string, unknown>;
    if (occurredAt !== undefined && (typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt)))) invalid();
    return { eventId: key(eventId), featureKey: key(featureKey), eventKey: key(eventKey), occurredAt };
  });
}

export function createUsageController(service: UsageService, authorize: ProjectRequest, projectId: string, maxBodyBytes: number) {
  const prefix = '/v1/access/admin/usage/';
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (req.method === 'POST' && url.pathname === '/v1/access/usage/events') {
      const context = await authorize(req, projectId, requestId);
      json(res, 202, await service.record(context, events(await readJsonBody(req, maxBodyBytes, 'USAGE'))));
      return true;
    }
    if (req.method !== 'GET' || !url.pathname.startsWith(prefix)) return false;
    const operation = url.pathname.slice(prefix.length);
    const feature = /^features\/([^/]+)$/.exec(operation);
    if (operation !== 'access' && operation !== 'summary' && !feature) return false;
    const context = await authorize(req, projectId, requestId);
    if (operation === 'access') json(res, 200, service.getAccess(context));
    else if (feature) json(res, 200, await service.describeFeature(context, key(feature[1]), range(url.searchParams.get('range'))));
    else json(res, 200, await service.summarize(context, range(url.searchParams.get('range'))));
    return true;
  };
}
