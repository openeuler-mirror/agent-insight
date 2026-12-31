/**
 * Defines the contract that turns the credential of a request into the call context of a project.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

/**
 * Identity of a caller within a project, without the request id.
 */
export type ProjectIdentity = Pick<WorkspaceContext, 'principalId' | 'projectId' | 'workspaceId'>;

/**
 * Authenticates request credentials and exposes the identity of an authenticated context.
 *
 * @remarks
 * Scope: a deployment serves one project; a `projectId` other than the project of the deployment is rejected with `PROJECT_FORBIDDEN`.
 * Caller: `apps/server/src/http/shared/project-request.ts`, which derives the authorization of every controller from it.
 */
export interface AccessService {
  /**
   * Verifies a credential and returns the call context of its project.
   *
   * @param input - credential of the request, the project it addresses, and the request id
   * @returns the call context of the caller; `workspaceId` equals `projectId`
   * @throws {ApplicationError} AUTH_REQUIRED - the credential is missing, malformed, expired, or belongs to a disabled account
   * @throws {ApplicationError} PROJECT_FORBIDDEN - the project of the request differs from the project of the deployment
   * @remarks
   * Credentials: a local account session, a mock account session, an external identity session, or the bootstrap token of the deployment, carried as a Bearer token or as a session cookie. Personal capture keys are verified by `AccountScopedKeys` instead.
   * REST: every project route runs through it; `GET /v1/projects/{projectId}/access/identity` returns the resulting identity.
   * @example
   * ```ts
   * import type { AccessService } from './access-service';
   *
   * declare const service: AccessService;
   * declare const credential: string | undefined;
   *
   * const context = await service.authenticate({ credential, projectId: 'default', requestId: 'request-1' });
   * console.log(context.principalId);
   * ```
   */
  authenticate(input: {
    readonly credential: string | undefined;
    readonly projectId: string;
    readonly requestId: string;
  }): Promise<WorkspaceContext>;
  /**
   * Returns the identity of an authenticated context.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @returns the identity of the caller without the request id
   */
  getIdentity(context: WorkspaceContext): ProjectIdentity;
}
