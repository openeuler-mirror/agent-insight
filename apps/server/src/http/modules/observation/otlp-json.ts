import type { IncomingMessage } from 'node:http';
import { observationError } from '../../../../../../packages/core/observation/validation/observation-errors';
import type { OtlpWireFormat } from '../../../../../../packages/core/observation/interfaces/trace-service';
import { readPayload } from '../../shared/project-request';

export async function readOtlpPayload(req: IncomingMessage, maxBytes: number, codePrefix: string, options: {
  readonly protobuf?: boolean;
  readonly mediaCode?: string;
  readonly sizeCode?: string;
} = {}): Promise<{ bytes: Buffer; wire: OtlpWireFormat }> {
  const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const media = type === 'application/json' ? 'json'
    : options.protobuf && (type === 'application/x-protobuf' || type === 'application/protobuf') ? 'protobuf' : undefined;
  const compression = req.headers['content-encoding']?.trim().toLowerCase() || 'identity';
  if (!media || (compression !== 'identity' && compression !== 'gzip')) {
    throw observationError(options.mediaCode ?? codePrefix + '_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a supported OTLP payload.');
  }
  const bytes = await readPayload(req, maxBytes, () =>
    observationError(options.sizeCode ?? codePrefix + '_TOO_LARGE', 'payload-too-large', 'The telemetry envelope exceeds the size limit.'));
  return { bytes, wire: { media, compression, maxBytes } };
}
