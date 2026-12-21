import type { ObservationSpan } from '../../api/modules/observation/observation';
import { spanText, traceSpanKind } from './trace-detail';

const prefix = 'agent_insight.inference.';
const gatewayId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface TraceInferenceCall {
  id: string;
  callId?: string;
  upstreamRequestId?: string;
  startedAt?: string;
  statusCode?: number;
  state?: string;
  model?: string;
  unassigned?: true;
}

function array(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > 2_000_000 || !value.trimStart().startsWith('[')) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

function requestId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 512 && !!value.trim() && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined;
}

function callDetails(fields: Record<string, unknown>) {
  const { started_at, status_code, state, upstream_request_id } = fields;
  const statusCode = typeof status_code === 'number' && Number.isInteger(status_code) && status_code >= 100 && status_code <= 599
    ? status_code : undefined;
  const upstreamRequestId = requestId(upstream_request_id);
  const startedAt = typeof started_at === 'string' && Number.isFinite(Date.parse(started_at)) ? started_at : undefined;
  return {
    ...(startedAt && { startedAt }), ...(statusCode && { statusCode }), ...(typeof state === 'string' && { state }),
    ...(upstreamRequestId && { upstreamRequestId }),
  };
}

export function modelInferenceCalls(span: ObservationSpan): TraceInferenceCall[] {
  if (traceSpanKind(span) !== 'model') return [];
  const { attributes } = span;
  const model = spanText(attributes['gen_ai.response.model'], attributes['gen_ai.request.model'], attributes.model);
  const calls = new Map<string, TraceInferenceCall>();
  for (const callId of array(attributes[prefix + 'call_ids'])) {
    if (typeof callId === 'string' && gatewayId.test(callId)) calls.set(callId, { id: callId, callId, model });
  }
  for (const entry of array(attributes[prefix + 'attempts'])) {
    const attempt = record(entry);
    const callId = typeof attempt.call_id === 'string' && gatewayId.test(attempt.call_id) ? attempt.call_id : undefined;
    const details = callDetails(attempt);
    const attemptId = requestId(attempt.attempt_id);
    const id = callId ?? (details.upstreamRequestId && attemptId ? `response:${span.spanId}:${attemptId}` : undefined);
    if (id) calls.set(id, { ...calls.get(id), id, callId, model, ...details });
  }
  for (const entry of array(attributes[prefix + 'upstream_request_ids'])) {
    const { call_id, request_id } = record(entry);
    const upstreamRequestId = requestId(request_id);
    const call = typeof call_id === 'string' ? calls.get(call_id) : undefined;
    if (call && upstreamRequestId) calls.set(call.id, { ...call, upstreamRequestId });
  }
  return [...calls.values()];
}

export function traceInferenceCalls(spans: readonly ObservationSpan[]): TraceInferenceCall[] {
  const calls = new Map<string, TraceInferenceCall>();
  for (const span of spans) {
    for (const call of modelInferenceCalls(span)) calls.set(call.id, { ...calls.get(call.id), ...call });
  }
  for (const span of spans) {
    for (const entry of array(span.attributes[prefix + 'unassigned_calls'])) {
      const fields = record(entry);
      const callId = fields.call_id;
      if (typeof callId === 'string' && gatewayId.test(callId) && !calls.has(callId)) {
        calls.set(callId, { id: callId, callId, unassigned: true, ...callDetails(fields) });
      }
    }
  }
  return [...calls.values()];
}

export function isTraceInferenceAvailable(framework: string | undefined, spans: readonly ObservationSpan[]): boolean {
  return ['opencode', 'qoder', 'qoder-cli', 'qoder-cn-cli'].includes(framework?.trim().toLowerCase() ?? '') || spans.some(({ attributes }) =>
    ['call_ids', 'attempts', 'upstream_request_ids', 'unassigned_calls'].some(key => attributes[prefix + key] !== undefined));
}

export function resolveInferenceAnalysisOrigin(input?: string): string | undefined {
  const value = input?.trim();
  if (!value || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
      ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function inferenceAnalysisUrl(input: string | undefined, id: string): string | undefined {
  const origin = resolveInferenceAnalysisOrigin(input);
  if (!origin || !requestId(id)) return undefined;
  const url = new URL('/model-performance', origin);
  url.searchParams.set('GlobalTrackNO', id);
  return url.href;
}
