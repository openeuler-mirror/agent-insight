import type { AccessService, CredentialVerifier } from '../interfaces/access-service';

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
