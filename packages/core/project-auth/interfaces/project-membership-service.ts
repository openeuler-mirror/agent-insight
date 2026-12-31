/**
 * Defines the contract for project access checks and for listing the members of a project.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

/**
 * Answers who may do what in a project and lists its members.
 *
 * @remarks
 * Scope: calls are limited to the project of the deployment; a context of another project or workspace is never allowed.
 * State: roles come from the local accounts of the deployment; the administrator account holds the `admin` role and every other account the `member` role.
 * Caller: `apps/server/src/controllers/project-auth/access.ts`.
 */
export interface ProjectMembershipService {
  /**
   * Checks whether the caller may perform an action in the project.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - the action to check and the id of the project it applies to
   * @returns whether the action is allowed; an unknown action or another project is never allowed
   * @remarks
   * Actions: `project:read` is allowed to every member; `project:manage` and `members:list` are allowed to administrators only.
   * REST: `POST /v1/projects/{projectId}/access/access-checks`.
   * @example
   * ```ts
   * import type { ProjectMembershipService } from './project-membership-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ProjectMembershipService;
   * declare const context: WorkspaceContext;
   *
   * const check = await service.checkAccess(context, { action: 'project:read', resourceId: context.projectId });
   * console.log(check.allowed);
   * ```
   */
  checkAccess(context: WorkspaceContext, input: { action: string; resourceId: string }): Promise<{ allowed: boolean }>;
  /**
   * Lists the members of the project.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - page size and the cursor of the previous page; the REST entry defaults to 50 members per page
   * @returns one page of members ordered by user name, and the cursor of the next page when more members follow
   * @throws {ApplicationError} PROJECT_MEMBERS_FORBIDDEN - the caller is not an administrator of the project
   * @throws {ApplicationError} PROJECT_MEMBERS_CURSOR_INVALID - `cursor` is malformed
   * @remarks
   * REST: `GET /v1/projects/{projectId}/access/members`.
   */
  listMembers(context: WorkspaceContext, query: { limit: number; cursor?: string }): Promise<{
    items: { principalId: string; role: string }[]; nextCursor?: string;
  }>;
}
