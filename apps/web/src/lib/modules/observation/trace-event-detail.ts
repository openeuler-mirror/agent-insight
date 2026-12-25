import type { ObservationSpan } from '../../api/modules/observation/observation';
import { evaluationPublicText } from '../../shared/evaluation-public-text';
import { indexTraceSpans, spanText, traceChildAgent, traceDescendants, traceDurationMs, traceSpanKind, traceSpanName, traceSpanPayload,
  traceTimelineRange, traceUsage } from './trace-detail';

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function structured(value: unknown): unknown {
  if (typeof value !== 'string' || value.length > 2_000_000 || !/^[{[]/.test(value.trimStart())) return value;
  try { return JSON.parse(value); } catch { return value; }
}

function messageText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(messageText).join('');
  const { text, content, parts } = record(value);
  return text != null || content != null || parts != null ? messageText(text ?? content ?? parts) : '';
}

function toolExitCode(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return;
  const code = Number(value);
  return Number.isFinite(code) ? code : undefined;
}

function eventFailure(status: string | undefined, otelStatus: unknown) {
  if (/cancel|interrupt/i.test(status ?? '')) return 'interrupted' as const;
  if (/denied|blocked/i.test(status ?? '')) return 'denied' as const;
  if (/error|fail|timed_out/i.test(status ?? '') || /error/i.test(String(otelStatus ?? ''))) return 'error' as const;
}

function eventStatus(fields: ObservationSpan['attributes']) {
  return spanText(fields['tool.status'], fields.toolStatus, fields['tool.outcome'], fields['openclaw.outcome'], fields.status,
    fields.traceStatus, record(fields.interaction).trace_status);
}

export function traceEventDetail(span: ObservationSpan) {
  const fields = span.attributes;
  const kind = traceSpanKind(span);
  const tool = kind === 'tool' || kind === 'skill' || kind === 'task';
  const interaction = record(fields.interaction);
  const payload = traceSpanPayload(span);
  const status = eventStatus(fields);
  const error = fields['tool.error'] ?? fields.toolError ?? fields.error;
  const reason = spanText(fields['exception.message'], fields['error.message'], fields['tool.error.message'], fields.errorMessage, error, record(error).message);
  const nativeDispatch = kind === 'task' && fields['gen_ai.tool.name'] === 'subagent_spawn' &&
    spanText(fields['openjiuwen.execution.subject.id']);
  const nativeResult = nativeDispatch ? record(structured(fields['gen_ai.tool.call.result'])) : undefined;
  const nativeTarget = nativeResult?.success === true ? record(nativeResult.data) : undefined;
  return {
    kind,
    status,
    failure: eventFailure(status, fields['otel.status_code']),
    reason: reason && evaluationPublicText(reason),
    exitCode: toolExitCode(fields['tool.exit_code'] ?? fields.toolExitCode ?? fields.exitCode ?? fields['qoder.tool.exit_code']),
    input: structured((tool ? fields['gen_ai.tool.call.arguments'] ?? fields['tool.arguments'] : undefined) ??
      fields.trace_args ?? interaction.trace_args ?? payload.input),
    output: (tool ? fields['gen_ai.tool.call.result'] ?? fields['tool.result'] ?? fields['tool.output'] : undefined) ??
      fields.trace_output ?? interaction.trace_output ?? payload.output,
    message: kind === 'message' ? messageText(structured(payload.content ?? payload.input)) : undefined,
    callId: tool ? spanText(fields['gen_ai.tool.call.id'], fields.toolCallId, fields['qoder.tool.use_id']) : undefined,
    childSessionId: kind === 'task' ? spanText(fields['agent.insight.tool.child.session.id'], fields['qoder.spawned_subagent.session_id'],
      nativeTarget?.subagent_id, nativeTarget?.sub_session_id) : undefined,
  };
}

export function traceEventTitle(span: ObservationSpan, event = traceEventDetail(span)) {
  const preview = event.message?.split('\n').find(line => line.trim())?.trim().slice(0, 60);
  return preview || traceSpanName(span);
}

function childSessionId(span: ObservationSpan) {
  return spanText(span.attributes.subagentSessionId, span.attributes['qoder.subagent.session_id'],
    span.attributes['openjiuwen.execution.subject.session_id']);
}

export function traceSpawnedChild(index: ReturnType<typeof indexTraceSpans>, task: ObservationSpan) {
  if (traceSpanKind(task) !== 'task') return;
  const childId = traceEventDetail(task).childSessionId;
  const caller = task.attributes['gen_ai.tool.name'] === 'subagent_spawn'
    ? spanText(task.attributes['openjiuwen.execution.subject.id']) : undefined;
  const delegatesTo = (span: ObservationSpan) => !caller ||
    (traceChildAgent(index, span.spanId) && span.attributes['openjiuwen.execution.subject.parent_id'] === caller);
  const direct = (index.children.get(task.spanId) ?? []).map(id => index.byId.get(id)!)
    .filter(item => traceChildAgent(index, item.span.spanId) && delegatesTo(item.span));
  const directMatch = childId ? direct.find(item => childSessionId(item.span) === childId) : direct[0];
  const related = childId && !directMatch ? index.items.filter(item =>
    item.kind === 'agent' && childSessionId(item.span) === childId && delegatesTo(item.span)) : [];
  const child = directMatch ?? (related.length === 1 ? related[0] : undefined);
  if (!child || !traceChildAgent(index, child.span.spanId)) return;

  const descendants = traceDescendants(index, child.span.spanId);
  const nested = new Set<string>();
  const ownCalls = descendants.filter(item => {
    const parent = item.span.parentSpanId;
    if (parent && nested.has(parent)) {
      nested.add(item.span.spanId);
      return false;
    }
    if (item.kind === 'agent') nested.add(item.span.spanId);
    return true;
  });
  const duration = traceDurationMs(traceTimelineRange(index, child));
  return {
    span: child.span,
    duration,
    status: [child, ...descendants].some(({ span }) => eventFailure(eventStatus(span.attributes), span.attributes['otel.status_code'])) ? 'error' as const
      : (duration ?? 0) > 60_000 ? 'slow' as const : 'ok' as const,
    tokens: traceUsage(ownCalls.map(item => item.span), child.span).total,
    models: ownCalls.filter(item => item.kind === 'model').length,
    tools: ownCalls.filter(item => item.kind === 'tool').length,
    skills: ownCalls.filter(item => item.kind === 'skill').length,
    children: ownCalls.filter(item => item.kind === 'agent').length,
  };
}

export type TraceSpawnedChild = NonNullable<ReturnType<typeof traceSpawnedChild>>;
