import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTelemetryService } from './observation-telemetry-service';
import type { AcceptedOtlpTraces, OtlpIntakeMetadata, OtlpWireFormat } from './trace-service';

export interface OtlpIngestionRequest extends OtlpIntakeMetadata {
  readonly signal: 'traces' | 'logs' | 'metrics';
  readonly content: Uint8Array;
  readonly wire: OtlpWireFormat;
  readonly key?: string;
}

export interface TelemetryIngestionService {
  ingestOtlp(context: WorkspaceContext, input: OtlpIngestionRequest): Promise<
    AcceptedOtlpTraces | undefined |
    (Awaited<ReturnType<ObservationTelemetryService['recordLogs']>> & { readonly observationEventsAccepted?: true }) |
    Awaited<ReturnType<ObservationTelemetryService['recordMetrics']>>
  >;
}
