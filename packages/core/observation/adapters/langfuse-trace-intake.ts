import { createHash, timingSafeEqual } from 'node:crypto';
import { observationError } from '../observation-errors';
import { decodeOtlpWire } from '../otlp-wire';
import { parseOtlp } from '../application/trace-input';
import type { LangfuseTraceIntake } from '../collector-integration-service';
import type { ObservationService } from '../trace-service';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest();

export function createLangfuseTraceIntake(
  config: { projectId: string; publicKey: string; secretKey: string },
  observation: Pick<ObservationService, 'acceptOtlp'>,
): LangfuseTraceIntake {
  const expectedPublic = digest(config.publicKey);
  const expectedSecret = digest(config.secretKey);
  return {
    authenticate(input) {
      const publicMatches = timingSafeEqual(digest(input.publicKey), expectedPublic);
      const secretMatches = timingSafeEqual(digest(input.secretKey), expectedSecret);
      if (!publicMatches || !secretMatches) {
        throw observationError('LANGFUSE_AUTH_REQUIRED', 'unauthenticated', 'Valid Langfuse credentials are required.');
      }
      if (input.projectId !== config.projectId) {
        throw observationError('LANGFUSE_PROJECT_FORBIDDEN', 'forbidden', 'The ingest credential belongs to another project.');
      }
      return { projectId: config.projectId, workspaceId: config.projectId, principalId: 'langfuse:' + config.publicKey, requestId: input.requestId };
    },
    async ingest(context, content, wire) {
      let spans: ReturnType<typeof parseOtlp>;
      try {
        spans = parseOtlp(decodeOtlpWire(content, 'traces', wire));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
          throw observationError('LANGFUSE_TRACE_TOO_LARGE', 'payload-too-large', 'The telemetry envelope exceeds the size limit.');
        }
        throw observationError('LANGFUSE_TRACE_INVALID', 'invalid-input', 'The Trace must be valid OTLP.');
      }
      await observation.acceptOtlp(context, content, 'langfuse:' + digest(content).toString('hex'), wire);
      return { status: 'accepted', received: spans.length, sessions: [...new Set(spans.map(span => span.traceId))] };
    },
  };
}
