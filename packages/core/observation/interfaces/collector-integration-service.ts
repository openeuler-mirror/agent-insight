/**
 * Defines the contracts that connect the Langfuse-compatible endpoint and the OpenCode Skill sync to the observation module.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

import type { OtlpWireFormat } from './trace-service';

/**
 * Accepts Langfuse-compatible trace exports that are authenticated with Langfuse-style keys.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/collector-integration.ts`.
 */
export interface LangfuseTraceIntake {
  /**
   * Authenticates a Langfuse export request.
   *
   * @param input - project id, public key, and secret key taken from the request, plus the request id
   * @returns the call context of the project when the keys match the configured pair; a Promise when a personal capture key is verified
   * @throws {ApplicationError} LANGFUSE_AUTH_REQUIRED - the keys match neither the configured pair nor a personal capture key
   * @throws {ApplicationError} LANGFUSE_PROJECT_FORBIDDEN - the project id differs from the project of the deployment
   */
  authenticate(input: { projectId: string; publicKey: string; secretKey: string; requestId: string }): WorkspaceContext | Promise<WorkspaceContext>;
  /**
   * Accepts a Langfuse trace export as an OTLP batch.
   *
   * @param context - call context returned by `authenticate`
   * @param content - raw OTLP body; JSON or protobuf, optionally gzip-compressed
   * @param wire - media type, compression, and size limit of the body; the body is read as uncompressed JSON when absent
   * @returns the acceptance; `received` is the number of spans and `sessions` the Trace ids found in the export
   * @throws {ApplicationError} LANGFUSE_TRACE_INVALID - the body is not a valid OTLP export
   * @throws {ApplicationError} LANGFUSE_TRACE_TOO_LARGE - the decoded body exceeds `wire.maxBytes`
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the batch could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: the receipt key is derived from the content, so the same export is stored once.
   * REST: `POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces`.
   * @example
   * ```ts
   * import type { LangfuseTraceIntake } from './collector-integration-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const intake: LangfuseTraceIntake;
   * declare const context: WorkspaceContext;
   * declare const body: Uint8Array;
   *
   * const accepted = await intake.ingest(context, body);
   * console.log(accepted.received);
   * ```
   */
  ingest(context: WorkspaceContext, content: Uint8Array, wire?: OtlpWireFormat): Promise<{
    status: 'accepted'; received: number; sessions: readonly string[];
  }>;
}

/**
 * Exposes uploaded Skills to an OpenCode client as a sync manifest.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/collector-integration.ts`.
 */
export interface OpenCodeSkillSync {
  /**
   * Lists the Skills that have an active version.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @returns the Skills; `id` and `name` are the Skill name, `version` is the active version, `updatedAt` is the creation time of that version as an ISO 8601 string, and `downloadUrl` is the path to download it
   * @throws {ApplicationError} SKILL_SYNC_MANIFEST_CURSOR_STALLED - the Skill catalog returns the same page cursor twice; retryable
   * @remarks
   * Cancellation: honors `context.signal` before each page of the Skill catalog.
   * REST: `GET /v1/projects/{projectId}/observation/ingest/sync/manifest`.
   */
  listManifest(context: WorkspaceContext): Promise<{ skills: {
    id: string; name: string; version: string; updatedAt: string; downloadUrl: string;
  }[] }>;
  /**
   * Makes one version of an uploaded Skill available to the OpenCode workspace of the caller.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param ref - Skill name and the version to activate
   * @returns the reference that was passed, once the workspace points to the version
   * @throws {ApplicationError} OPENCODE_SKILL_SYNC_INVALID - `skillId` or `version` is malformed, or the version has no `SKILL.md`
   * @throws {ApplicationError} OPENCODE_SKILL_DIRECTORY_NOT_CONFIGURED - no Skill directory is configured on the server; retryable
   * @throws {ApplicationError} OPENCODE_SKILL_DESTINATION_CONFLICT - a file or link other than the managed one occupies the destination of the version
   * @remarks
   * REST: `POST /v1/projects/{projectId}/observation/ingest/sync/opencode`.
   */
  syncVersion(context: WorkspaceContext, ref: { skillId: string; version: string }): Promise<{ success: true; skillId: string; version: string }>;
}
