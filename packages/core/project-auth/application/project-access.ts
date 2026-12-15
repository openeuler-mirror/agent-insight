import type { AccessService } from '../interfaces/access-service';
import type { CredentialVerifier } from '../interfaces/internal/account-credentials';

export function createAccessService(verifier: CredentialVerifier): AccessService {
  return {
    async authenticate({ credential, projectId, requestId }) {
      return { ...await verifier.authenticate(credential, projectId), requestId };
    },
    getIdentity({ principalId, projectId, workspaceId }) {
      return { principalId, projectId, workspaceId };
    },
  };
}
