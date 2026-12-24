import type { IncomingMessage, ServerResponse } from 'node:http';
import { Field, Type } from 'protobufjs';
import type { ErrorReporter } from '../../../../../packages/core/foundation/common/errors/app-error';
import { httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import type { TelemetryIngestionService } from '../../../../../packages/core/observation/interfaces/telemetry-ingestion-service';
import type { ObservedIpResolver } from '../../http/modules/observation/observation-observed-ip';
import { readOtlpPayload } from '../../http/modules/observation/otlp-json';
import type { CaptureProjectRequest } from '../../http/shared/project-request';

const exportPath = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/observation\/otlp\/v1\/(traces|logs|metrics)$/;
const protobufStatus = new Type('Status').add(new Field('message', 2, 'string'));
const corsHeaders = ['Authorization', 'Content-Type', 'Content-Encoding', 'Idempotency-Key'];
const emptyExportResponse = Buffer.alloc(0);
const observationEventsAccepted = 'X-Agent-Insight-Observation-Events-Accepted';
const observationTraceId = 'X-Agent-Insight-Trace-Id';

type Options = {
  readonly authorize: CaptureProjectRequest;
  readonly telemetry: TelemetryIngestionService;
  readonly reporter: ErrorReporter;
  readonly instanceId: string;
  readonly maxBodyBytes: number;
  readonly corsOrigins: readonly string[];
  readonly observedIp?: ObservedIpResolver;
};

export function createObservationOtlpController(options: Options) {
  const origins = new Set(options.corsOrigins);
  const allowedHeaders = new Set(corsHeaders.map(header => header.toLowerCase()));
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string): Promise<boolean> => {
    const match = exportPath.exec(url.pathname);
    if (!match || req.method !== 'POST' && req.method !== 'OPTIONS') return false;
    const [, projectId] = match;
    const signal = match[2] as 'traces' | 'logs' | 'metrics';
    const media = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    const protobuf = media === 'application/x-protobuf' || media === 'application/protobuf';
    const contentType = protobuf ? 'application/x-protobuf' : 'application/json';
    const responseHeaders = { 'Content-Type': contentType, 'Cache-Control': 'no-store' };
    try {
      res.setHeader('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      const origin = req.headers.origin;
      if (origin) {
        if (!origins.has(origin)) {
          throw observationError('OBSERVATION_INGEST_ORIGIN_NOT_ALLOWED', 'forbidden', 'This origin is not configured for cross-origin ingestion.');
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Expose-Headers', ['X-Request-Id', 'X-Error-Id', 'X-Error-Code',
          observationEventsAccepted, observationTraceId].join(', '));
      }
      if (req.method === 'OPTIONS') {
        const method = req.headers['access-control-request-method'];
        const declared = req.headers['access-control-request-headers'];
        const headers = typeof declared === 'string' ? declared.split(',').map(header => header.trim().toLowerCase()).filter(Boolean) : [];
        if (method && method.toUpperCase() !== 'POST' || headers.some(header => !allowedHeaders.has(header))) {
          throw observationError('OBSERVATION_INGEST_PREFLIGHT_INVALID', 'invalid-input', 'The requested cross-origin method or headers are not allowed.');
        }
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': corsHeaders.join(', '),
          'Cache-Control': 'no-store',
        }).end();
        return true;
      }
      if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide an authorized capture credential.');
      const context = await options.authorize(req, projectId, requestId);
      const key = signal === 'traces' ? req.headers['idempotency-key'] : undefined;
      if (key !== undefined && (typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key))) {
        throw observationError('OBSERVATION_TELEMETRY_INVALID_RECEIPT_KEY', 'invalid-input', 'Provide a valid idempotency key.');
      }
      const { bytes, wire } = await readOtlpPayload(req, options.maxBodyBytes, 'OBSERVATION_TELEMETRY', { protobuf: true });
      const observedIp = signal === 'traces' ? options.observedIp?.(req) : undefined;
      const captureUsername = context.captureUsername;
      const receipt = await options.telemetry.ingestOtlp(context, {
        signal, content: bytes, wire, key, observedIp, ...(captureUsername && { captureUsername }),
      });
      if (signal === 'logs' && receipt && 'observationEventsAccepted' in receipt && receipt.observationEventsAccepted) {
        res.setHeader(observationEventsAccepted, '1');
      }
      if (signal === 'traces' && receipt && 'traceIds' in receipt && receipt.traceIds.length === 1 && receipt.receipt.state !== 'failed') {
        res.setHeader(observationTraceId, receipt.traceIds[0]);
      }
      res.writeHead(200, responseHeaders).end(protobuf ? emptyExportResponse : '{}');
    } catch (error) {
      const { category, response } = options.reporter.capture(error, { requestId, module: 'observation', instanceId: options.instanceId });
      if (!res.destroyed && !res.headersSent) {
        const status = { message: response.message };
        res.writeHead(httpStatusForError(category), {
          ...responseHeaders, 'X-Error-Id': response.error_id, 'X-Error-Code': response.code,
        }).end(protobuf ? Buffer.from(protobufStatus.encode(status).finish()) : JSON.stringify(status));
      } else if (!res.destroyed) res.destroy();
    }
    return true;
  };
}
