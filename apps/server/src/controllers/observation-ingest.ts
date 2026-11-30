import { readOtlpPayload } from '../http/otlp-json';
import { decodeOtlpWire } from '../../../../packages/core/observation/otlp-wire';
import { parseFrameworkCompletion, parseFrameworkSupplement, parseFrameworkUpload } from '../../../../packages/core/observation/observation-framework-input';
import type { ObservationFrameworkService } from '../../../../packages/core/observation/observation-framework-service';
import { parseObservedLogs, parseObservedMetrics } from '../../../../packages/core/observation/observation-telemetry-input';
import type { ObservationTelemetryService } from '../../../../packages/core/observation/observation-telemetry-service';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { observationError } from '../../../../packages/core/observation/observation-errors';
import type { ObservationRasService, RasEventInput } from '../../../../packages/core/observation/observation-ras-service';
import type { ObservationValue } from '../../../../packages/core/observation/trace-service';
import { json, readJsonPayload, type ProjectRequest } from '../http/project-request';

const preflightRoutes = new Set([
  'ingest/claude/context', 'ingest/collaborations/events', 'goal-plus/snapshots', 'logs', 'metrics', 'traces',
  'ingest/ras-events', 'langfuse/api/public/otel/v1/traces',
]);
const acceptedHeaders = ['Authorization', 'Content-Type', 'Content-Encoding', 'Idempotency-Key', 'X-Langfuse-Public-Key', 'X-Langfuse-Secret-Key'];
const invalidEvent = () => observationError('OBSERVATION_RAS_INPUT_INVALID', 'invalid-input', 'Provide valid reliability event or task fields.');

function required(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw invalidEvent();
  return input.trim();
}
function optional(input: unknown) {
  return input === undefined ? undefined : required(input);
}
function parseEvent(input: unknown): RasEventInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidEvent();
  const event = input as Record<string, unknown>;
  const timestamp = typeof event.ts === 'number' && Number.isSafeInteger(event.ts) && event.ts >= 0 ? new Date(event.ts) :
    typeof event.ts === 'string' ? new Date(event.ts) : undefined;
  if (event.ts !== undefined && (!timestamp || !Number.isFinite(+timestamp))) throw invalidEvent();
  return {
    taskId: required(event.taskId), deliveryId: required(event.deliveryId), type: required(event.type),
    ts: timestamp?.toISOString(), framework: optional(event.framework), anomalyKind: optional(event.anomalyKind),
    severity: optional(event.severity), summary: optional(event.summary), actionTypes: optional(event.actionTypes),
    rasSessionKey: optional(event.rasSessionKey), payload: event.payload as ObservationValue | undefined,
  };
}
function deleteTaskIds(body: Record<string, unknown>): string[] {
  if (Object.keys(body).length !== 1) throw invalidEvent();
  if (body.taskId !== undefined) return [required(body.taskId)];
  if (!Array.isArray(body.taskIds) || body.taskIds.length < 1 || body.taskIds.length > 200) throw invalidEvent();
  return [...new Set(body.taskIds.map(required))];
}

export function createObservationIngestController(
  ras: ObservationRasService, authorize: ProjectRequest,
  options: {
    readonly maxBodyBytes: number;
    readonly corsOrigins: readonly string[];
    readonly telemetry?: ObservationTelemetryService;
    readonly framework?: ObservationFrameworkService;
  },
) {
  const allow = new Set(options.corsOrigins);
  async function body(req: IncomingMessage) {
    const bytes = await readJsonPayload(req, options.maxBodyBytes, {
      unsupportedMedia: () => observationError('OBSERVATION_RAS_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a JSON request body.'),
      tooLarge: () => observationError('OBSERVATION_RAS_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The reliability event exceeds the size limit.'),
    });
    let payload: unknown;
    try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalidEvent(); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalidEvent();
    return payload as Record<string, unknown>;
  }

  async function telemetryPayload(req: IncomingMessage, signal: 'logs' | 'metrics') {
    const { bytes, wire } = await readOtlpPayload(req, options.maxBodyBytes, 'OBSERVATION_TELEMETRY', { protobuf: signal === 'metrics' });
    try { return decodeOtlpWire(bytes, signal, wire); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
        throw observationError('OBSERVATION_TELEMETRY_TOO_LARGE', 'payload-too-large', 'The telemetry envelope exceeds the size limit.');
      }
      throw observationError('OBSERVATION_TELEMETRY_INVALID', 'invalid-input', 'Provide a valid OTLP payload.');
    }
  }

  function crossOrigin(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
    if (origin && !allow.has(origin)) {
      throw observationError('OBSERVATION_INGEST_ORIGIN_NOT_ALLOWED', 'forbidden', 'This origin is not configured for cross-origin ingestion.');
    }
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/observation\/(.+)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route] = match;
    const q = url.searchParams;
    if (req.method === 'OPTIONS' && preflightRoutes.has(route)) {
      crossOrigin(req, res);
      const method = req.headers['access-control-request-method'];
      const declared = req.headers['access-control-request-headers'];
      const headers = typeof declared === 'string' ? declared.split(',').map(header => header.trim().toLowerCase()).filter(Boolean) : [];
      if (method && method.toUpperCase() !== 'POST' || headers.some(header => !acceptedHeaders.some(name => name.toLowerCase() === header))) {
        throw observationError('OBSERVATION_INGEST_PREFLIGHT_INVALID', 'invalid-input', 'The requested cross-origin method or headers are not allowed.');
      }
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': acceptedHeaders.join(', '), 'Cache-Control': 'no-store',
      }).end();
      return true;
    }
    if (req.method === 'POST' && preflightRoutes.has(route) && req.headers.origin && allow.has(req.headers.origin)) crossOrigin(req, res);
    if (req.method === 'POST' && options.framework &&
        ['ingest/claude/context', 'ingest/upload', 'ingest/opencode/session-complete'].includes(route)) {
      if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide an authorized capture credential.');
      const context = await authorize(req, projectId, requestId);
      const payload = await body(req);
      if (route === 'ingest/claude/context') {
        const { sessionId, items } = parseFrameworkSupplement(payload);
        json(res, 200, await options.framework.supplementClaudeContext(context, sessionId, items));
      } else if (route === 'ingest/opencode/session-complete') {
        const { taskId, completedAt } = parseFrameworkCompletion(payload);
        json(res, 200, await options.framework.completeOpenCodeSession(context, taskId, completedAt));
      } else json(res, 200, await options.framework.uploadInteractions(context, parseFrameworkUpload(payload)));
      return true;
    }
    if (req.method === 'POST' && (route === 'logs' || route === 'metrics') && options.telemetry) {
      if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide an authorized capture credential.');
      const context = await authorize(req, projectId, requestId);
      const payload = await telemetryPayload(req, route);
      json(res, 200, route === 'logs' ? await options.telemetry.recordLogs(context, parseObservedLogs(payload)) :
        await options.telemetry.recordMetrics(context, parseObservedMetrics(payload)));
      return true;
    }
    if (!req.method || !['GET', 'POST', 'DELETE'].includes(req.method) || route !== 'ingest/ras-events') return false;
    if (req.method === 'POST' && !req.headers.authorization) {
      throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide an authorized capture credential.');
    }
    const context = await authorize(req, projectId, requestId);
    if (req.method === 'POST') {
      const input = await body(req);
      if ('events' in input && (Object.keys(input).length !== 1 || !Array.isArray(input.events) || !input.events.length)) throw invalidEvent();
      const events = (Array.isArray(input.events) ? input.events : [input]).map(parseEvent);
      json(res, 200, { status: 'ok', ...await ras.recordEvents(context, events) });
      return true;
    }
    if (req.method === 'DELETE') {
      json(res, 200, { status: 'ok', ...await ras.deleteTasks(context, deleteTaskIds(await body(req))) });
      return true;
    }
    const multiple = q.get('taskIds');
    const single = q.get('taskId');
    const taskIds = multiple !== null ? [...new Set(multiple.split(',').map(id => id.trim()).filter(Boolean))] : single ? [single] : [];
    const summary = q.get('summary');
    const limit = Number(q.get('limit') ?? '200');
    if (summary !== null && summary !== '0' && summary !== '1' || !Number.isSafeInteger(limit) || limit < 1) throw invalidEvent();
    if (summary === '1') {
      if (taskIds.length) json(res, 200, { status: 'ok', byTask: await ras.summarizeTasks(context, taskIds) });
      else json(res, 200, { status: 'ok', traces: await ras.listRecentTraces(context, limit) });
    } else json(res, 200, { status: 'ok', ...await ras.listEvents(context, { taskIds, limit }) });
    return true;
  };
}
