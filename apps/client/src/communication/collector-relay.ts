import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Logger } from '../../../../packages/core/foundation/common/logging/logger';
import { claudeContextOtlpEvent } from '../../../../packages/core/observation/interfaces/observation-framework-service';
import type { ObservationValue } from '../../../../packages/core/observation/interfaces/trace-service';
import { parseFrameworkSupplement } from '../../../../packages/core/observation/validation/observation-framework-input';
import { deviceIdPattern } from './device-request';

const legacyClaudeContext = '/api/ingest/claude/context';
const routes = new Map<string, string>([
  ...['traces', 'logs', 'metrics'].flatMap<readonly [string, string]>(signal => [
    ['/api/ingest/otel/v1/' + signal, 'otlp/v1/' + signal],
    ['/v1/' + signal, 'otlp/v1/' + signal],
  ]),
  ['/api/ingest/upload', 'ingest/upload'],
  [legacyClaudeContext, 'otlp/v1/logs'],
  ['/api/ingest/collaborations/sessions', 'ingest/collaborations/sessions'],
  ['/api/ingest/collaborations/events', 'ingest/collaborations/events'],
]);
const tokenPattern = /^[!-~]{24,512}$/;
const loopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const maxRequestBytes = 32 * 1024 ** 2;
const forwardingHeaders = ['content-type', 'content-encoding', 'idempotency-key'] as const;
const responseHeaders = ['content-type', 'x-error-id', 'x-error-code', 'retry-after'] as const;
const hash = (value: string) => createHash('sha256').update(value).digest();

function encodeLogValue(value: ObservationValue): unknown {
  if (value === null) return {};
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeLogValue) } };
  return { kvlistValue: { values: Object.entries(value).map(([key, item]) => ({ key, value: encodeLogValue(item) })) } };
}

function encodeClaudeContext(body: Uint8Array) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const { sessionId, items } = parseFrameworkSupplement(JSON.parse(decoder.decode(body)));
  return Buffer.from(JSON.stringify({ resourceLogs: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] },
    scopeLogs: [{ scope: { name: 'agent-insight.collector-relay' }, logRecords: [{
      eventName: claudeContextOtlpEvent,
      attributes: [{ key: 'session.id', value: { stringValue: sessionId } }],
      body: encodeLogValue({ sessionId, items: items.map(item => item.value) }),
    }] }],
  }] }));
}

export interface CollectorRelayConfig {
  readonly origin: string;
  readonly projectId: string;
  readonly projectToken: string;
  readonly sourceToken: string;
  readonly logger?: Logger;
}

function collectorCredential(req: IncomingMessage) {
  const key = req.headers['x-witty-api-key'];
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    return key === undefined ? /^Bearer ([!-~]{24,512})$/i.exec(authorization)?.[1] : undefined;
  }
  return typeof key === 'string' && tokenPattern.test(key) ? key : undefined;
}

async function readBatch(req: IncomingMessage) {
  if (Number(req.headers['content-length']) > maxRequestBytes) return;
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    received += chunk.length;
    if (received > maxRequestBytes) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, received);
}

export function createCollectorRelay(config: CollectorRelayConfig) {
  const url = URL.parse(config.origin);
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHostnames.has(url.hostname))) ||
      url.pathname !== '/' || url.username || url.password || url.search || url.hash ||
      !deviceIdPattern.test(config.projectId) || !tokenPattern.test(config.projectToken) || !tokenPattern.test(config.sourceToken)) {
    throw new Error('COLLECTOR_RELAY_CONFIGURATION_INVALID');
  }
  const base = url.origin + '/v1/projects/' + config.projectId + '/observation/';
  const expected = hash(config.sourceToken);

  function reject(res: ServerResponse, status: number, code: string, requestId: string) {
    const errorId = randomUUID();
    config.logger?.log(status >= 500 ? 'error' : 'warn', 'Collector relay request failed', {
      requestId, errorId, code, module: 'collector-relay',
    });
    if (!res.destroyed && !res.headersSent) {
      res.writeHead(status, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Error-Code': code, 'X-Error-Id': errorId,
      }).end(JSON.stringify({ code, error_id: errorId, request_id: requestId }));
    }
  }

  return createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (req, res) => {
    const requestId = randomUUID();
    const path = req.url && routes.get(req.url);
    if (req.method !== 'POST' || !path) return reject(res, 404, 'COLLECTOR_RELAY_ROUTE_NOT_FOUND', requestId);
    const credential = collectorCredential(req);
    if (!loopbackAddresses.has(req.socket.remoteAddress ?? '') || !credential || !timingSafeEqual(hash(credential), expected)) {
      return reject(res, 401, 'COLLECTOR_RELAY_AUTH_REQUIRED', requestId);
    }

    try {
      let body = await readBatch(req);
      if (!body) return reject(res, 413, 'COLLECTOR_RELAY_PAYLOAD_TOO_LARGE', requestId);
      const headers = new Headers({ Authorization: 'Bearer ' + config.projectToken });
      for (const key of forwardingHeaders) {
        if (typeof req.headers[key] === 'string') headers.set(key, req.headers[key]);
      }
      const convertClaude = req.url === legacyClaudeContext;
      if (convertClaude) {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') ||
            (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
          return reject(res, 415, 'COLLECTOR_RELAY_MEDIA_UNSUPPORTED', requestId);
        }
        try { body = encodeClaudeContext(body); }
        catch { return reject(res, 400, 'COLLECTOR_RELAY_CLAUDE_CONTEXT_INVALID', requestId); }
        if (body.length > maxRequestBytes) return reject(res, 413, 'COLLECTOR_RELAY_PAYLOAD_TOO_LARGE', requestId);
        headers.set('Content-Type', 'application/json');
        headers.delete('Content-Encoding');
      }
      const response = await fetch(base + path, {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      if (convertClaude && response.ok && response.headers.get('X-Agent-Insight-Observation-Events-Accepted') !== '1') {
        await response.body?.cancel();
        return reject(res, 503, 'COLLECTOR_RELAY_OBSERVATION_EVENTS_UNCONFIRMED', requestId);
      }
      for (const key of responseHeaders) {
        const value = response.headers.get(key);
        if (value) res.setHeader(key, value);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (res.headersSent) res.destroy();
      else reject(res, 503, 'COLLECTOR_RELAY_UPSTREAM_UNAVAILABLE', requestId);
    }
  });
}
