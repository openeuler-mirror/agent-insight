import { createHash, timingSafeEqual } from 'node:crypto';
import { observationError } from '../validation/observation-errors';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { LangfuseTraceIntake } from '../interfaces/collector-integration-service';
import type { OtlpTraceIntake } from '../interfaces/trace-service';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest();

export function createLangfuseTraceIntake(
  config: { projectId: string; publicKey?: string; secretKey?: string;
    personal?: (key: string) => Promise<{ principalId: string; username: string } | undefined> },
  observation: OtlpTraceIntake,
): LangfuseTraceIntake {
  const expectedPublic = config.publicKey && digest(config.publicKey);
  const expectedSecret = config.secretKey && digest(config.secretKey);
  const unauthorized = () => observationError('LANGFUSE_AUTH_REQUIRED', 'unauthenticated', 'Valid Langfuse credentials are required.');
  const authorizeProject = (projectId: string) => {
    if (projectId !== config.projectId) throw observationError('LANGFUSE_PROJECT_FORBIDDEN', 'forbidden', 'The ingest credential belongs to another project.');
  };
  return {
    authenticate(input) {
      const publicMatches = expectedPublic && timingSafeEqual(digest(input.publicKey), expectedPublic);
      const secretMatches = expectedSecret && timingSafeEqual(digest(input.secretKey), expectedSecret);
      if (!publicMatches || !secretMatches) {
        if (!config.personal) throw unauthorized();
        return config.personal(input.secretKey).then(account => {
          if (!account || account.username !== input.publicKey) throw unauthorized();
          authorizeProject(input.projectId);
          return { projectId: config.projectId, workspaceId: config.projectId, principalId: account.principalId, requestId: input.requestId };
        });
      }
      authorizeProject(input.projectId);
      return { projectId: config.projectId, workspaceId: config.projectId, principalId: 'langfuse:' + config.publicKey, requestId: input.requestId };
    },
    async ingest(context, content, wire) {
      try {
        const accepted = await observation.acceptOtlpExport(context, content, 'langfuse:' + digest(content).toString('hex'), wire);
        return { status: 'accepted', received: accepted?.spanCount ?? 0, sessions: accepted?.traceIds ?? [] };
      } catch (error) {
        const code = error instanceof ApplicationError && error.definition.code;
        if (code === 'TRACE_PAYLOAD_TOO_LARGE') {
          throw observationError('LANGFUSE_TRACE_TOO_LARGE', 'payload-too-large', 'The telemetry envelope exceeds the size limit.');
        }
        if (code === 'TRACE_INVALID_OTLP') {
          throw observationError('LANGFUSE_TRACE_INVALID', 'invalid-input', 'The Trace must be valid OTLP.');
        }
        throw error;
      }
    },
  };
}
