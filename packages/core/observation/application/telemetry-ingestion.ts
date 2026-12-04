import { projectFrameworkLogSpans } from '../adapters/framework-otlp-logs';
import { observationError } from '../validation/observation-errors';
import { parseObservedLogs, parseObservedMetrics, parseOtlpTelemetryEnvelope } from '../validation/observation-telemetry-input';
import type { ObservationTelemetryService } from '../interfaces/observation-telemetry-service';
import { decodeOtlpWire } from '../adapters/otlp-wire';
import type { OtlpIngestionRequest, TelemetryIngestionService } from '../interfaces/telemetry-ingestion-service';
import type { NormalizedTraceIntake, OtlpTraceIntake } from '../interfaces/trace-service';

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
  frameworkTraces?: NormalizedTraceIntake): TelemetryIngestionService {
  return {
    async ingestOtlp(context, input) {
      if (input.signal === 'traces') return traces.acceptOtlpExport(context, input.content, input.key, input.wire,
        input.observedIp !== undefined || input.captureUsername !== undefined
          ? { ...(input.observedIp && { observedIp: input.observedIp }), ...(input.captureUsername && { captureUsername: input.captureUsername }) }
          : undefined);
      const envelope = parseOtlpTelemetryEnvelope(decodeTelemetry(input));
      if (input.signal === 'metrics') return archive.recordMetrics(context, parseObservedMetrics(envelope), envelope);
      const logs = parseObservedLogs(envelope);
      const receipt = await archive.recordLogs(context, logs, envelope);
      if (frameworkTraces) {
        const projected = projectFrameworkLogSpans(context, logs);
        const { captureUsername } = input;
        const spans = captureUsername ? projected.map(span => ({
          ...span, attributes: { ...span.attributes, traceUser: captureUsername },
        })) : projected;
        if (spans.length) await frameworkTraces.acceptSpans(context, spans, 'framework-logs');
      }
      return receipt;
    },
  };
}
