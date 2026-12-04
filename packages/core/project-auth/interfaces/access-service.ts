import type { WorkspaceContext } from '../../foundation/common/context/call-context';

export type ProjectIdentity = Pick<WorkspaceContext, 'principalId' | 'projectId' | 'workspaceId'>;

export interface CredentialVerifier {
  authenticate(credential: string | undefined, projectId: string): Promise<ProjectIdentity>;
}

export interface AccessService {
  authenticate(input: {
    readonly credential: string | undefined;
    readonly projectId: string;
    readonly requestId: string;
  }): Promise<WorkspaceContext>;
  getIdentity(context: WorkspaceContext): ProjectIdentity;
}
