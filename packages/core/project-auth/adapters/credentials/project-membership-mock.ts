import { ApplicationError } from '../../../foundation/common/errors/runtime';
import type { ProjectMembershipService } from '../../interfaces/project-membership-service';

export function createProjectMembershipMock(roleFor: (principalId: string) => 'admin' | 'member'): ProjectMembershipService {
  return {
    async checkAccess(context, { action, resourceId }) {
      const isProject = resourceId === context.projectId;
      const allowed = isProject && (action === 'project:read' || (roleFor(context.principalId) === 'admin' &&
        (action === 'project:manage' || action === 'members:list')));
      return { allowed };
    },
    async listMembers(context, { cursor }) {
      if (roleFor(context.principalId) !== 'admin') {
        throw new ApplicationError({ code: 'PROJECT_MEMBERS_FORBIDDEN', category: 'forbidden',
          safeMessage: 'Project administrator access is required.', retryable: false });
      }
      if (cursor !== undefined) {
        throw new ApplicationError({ code: 'PROJECT_MEMBERS_CURSOR_INVALID', category: 'invalid-input',
          safeMessage: 'The membership cursor is invalid.', retryable: false });
      }
      return { items: [{ principalId: context.principalId, role: 'admin' }] };
    },
  };
}
