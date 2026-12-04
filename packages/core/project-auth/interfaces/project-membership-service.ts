import type { WorkspaceContext } from '../../foundation/common/context/call-context';

export interface ProjectMembershipService {
  checkAccess(context: WorkspaceContext, input: { action: string; resourceId: string }): Promise<{ allowed: boolean }>;
  listMembers(context: WorkspaceContext, query: { limit: number; cursor?: string }): Promise<{
    items: { principalId: string; role: string }[]; nextCursor?: string;
  }>;
}
