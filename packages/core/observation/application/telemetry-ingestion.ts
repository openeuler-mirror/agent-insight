import { projectFrameworkLogSpans } from '../adapters/framework-otlp-logs';
import { claudeContextOtlpEvent, type ClaudeLogTrace, type ObservationFrameworkService } from '../interfaces/observation-framework-service';
import type { ReportedCollaborationsService } from '../interfaces/observation-relationships-service';
import { observationError } from '../validation/observation-errors';
import { parseFrameworkSupplement } from '../validation/observation-framework-input';
import { parseObservedLogs, parseObservedMetrics, parseOtlpTelemetryEnvelope } from '../validation/observation-telemetry-input';
import type { ObservationTelemetryService, ObservedLog } from '../interfaces/observation-telemetry-service';
import { decodeOtlpWire } from '../adapters/otlp-wire';
import type { OtlpIngestionRequest, TelemetryIngestionService } from '../interfaces/telemetry-ingestion-service';
import type { NormalizedTraceIntake, ObservationSpan, OtlpTraceIntake } from '../interfaces/trace-service';
import { decodeOtlpValue } from './trace-input';
import { parseCollaborationLogs } from './collaboration-otlp';

const invalidClaudeContext = () => observationError('OBSERVATION_TELEMETRY_INVALID', 'invalid-input', 'Provide valid Claude Code context in an OTLP Log event.');

function claudeSupplement(log: ObservedLog) {
  if (!['claude-code', 'claudecode'].includes(log.framework.toLowerCase())) throw invalidClaudeContext();
  let body: unknown;
  try { body = decodeOtlpValue(log.payload.body); } catch { throw invalidClaudeContext(); }
  const supplement = parseFrameworkSupplement(body);
  if (log.sessionId !== undefined && log.sessionId.trim() !== supplement.sessionId.trim()) throw invalidClaudeContext();
  return supplement;
}

function claudeAnchors(spans: readonly ObservationSpan[]) {
  const anchors = new Map<string, ClaudeLogTrace>();
  for (const span of spans) {
    const sessionId = span.attributes['task.id'];
    if (span.attributes['agent_insight.framework'] !== 'claudecode' || typeof sessionId !== 'string') continue;
    const prior = anchors.get(sessionId);
    if (!prior || BigInt(span.startTimeUnixNano) < BigInt(prior.startTimeUnixNano)) {
      anchors.set(sessionId, { sessionId, traceId: span.traceId, spanId: span.spanId, startTimeUnixNano: span.startTimeUnixNano });
    }
  }
  return anchors.values();
}

function decodeTelemetry(input: OtlpIngestionRequest) {
  try {
    return decodeOtlpWire(input.content, input.signal, input.wire);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
      throw observationError('OBSERVATION_TELEMETRY_TOO_LARGE', 'payload-too-large', 'The telemetry envelope exceeds the size limit.');
    }
    throw observationError('OBSERVATION_TELEMETRY_INVALID', 'invalid-input', 'Provide a valid OTLP payload.');
  }
}

export function createTelemetryIngestion(traces: OtlpTraceIntake, archive: ObservationTelemetryService,
  frameworkTraces?: NormalizedTraceIntake, options: {
    framework?: Pick<ObservationFrameworkService, 'supplementClaudeContext' | 'bindClaudeLogTrace'>;
    collaborations?: Pick<ReportedCollaborationsService, 'recordCollaboration' | 'bindCollaboration'>;
  } = {}): TelemetryIngestionService {
  const { framework, collaborations } = options;
  return {
    async ingestOtlp(context, input) {
      if (input.signal === 'traces') return traces.acceptOtlpExport(context, input.content, input.key, input.wire,
        input.observedIp !== undefined || input.captureUsername !== undefined
          ? { ...(input.observedIp && { observedIp: input.observedIp }), ...(input.captureUsername && { captureUsername: input.captureUsername }) }
          : undefined);
      const envelope = parseOtlpTelemetryEnvelope(decodeTelemetry(input));
      if (input.signal === 'metrics') return archive.recordMetrics(context, parseObservedMetrics(envelope), envelope);
      const logs = parseObservedLogs(envelope);
      const contextLogs = logs.filter(log => log.payload.eventName === claudeContextOtlpEvent);
      if (contextLogs.length && !framework) throw invalidClaudeContext();
      const supplements = contextLogs.map(claudeSupplement);
      const collaborationLogs = parseCollaborationLogs(logs);
      if (collaborationLogs.length && !collaborations) {
        throw observationError('OBSERVATION_RELATIONSHIP_INGEST_UNAVAILABLE', 'unavailable', 'Collaboration intake is temporarily unavailable.');
      }
      const receipt = await archive.recordLogs(context, logs, envelope);
      if (frameworkTraces) {
        const projected = projectFrameworkLogSpans(context, logs.filter(log => log.payload.eventName !== claudeContextOtlpEvent));
        const { captureUsername } = input;
        const spans = captureUsername ? projected.map(span => ({
          ...span, attributes: { ...span.attributes, traceUser: captureUsername },
        })) : projected;
        if (spans.length) await frameworkTraces.acceptSpans(context, spans, 'framework-logs');
        if (framework?.bindClaudeLogTrace) {
          for (const anchor of claudeAnchors(spans)) await framework.bindClaudeLogTrace(context, anchor);
        }
      }
      if (framework) {
        for (const { sessionId, items } of supplements) {
          const result = await framework.supplementClaudeContext(context, sessionId, items);
          if (result.truncated > 0) {
            throw observationError('OBSERVATION_CLAUDE_CONTEXT_LIMIT', 'payload-too-large', 'The Claude Code session context limit was reached.');
          }
        }
      }
      if (collaborations) {
        for (const item of collaborationLogs) {
          if (item.kind === 'session') await collaborations.bindCollaboration(context, item.value);
          else await collaborations.recordCollaboration(context, item.value);
        }
      }
      return supplements.length || collaborationLogs.length ? { ...receipt, observationEventsAccepted: true as const } : receipt;
    },
  };
}
