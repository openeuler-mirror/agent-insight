import { createHash, timingSafeEqual } from 'node:crypto';
import { ApplicationError } from '../../../foundation/common/errors/runtime';
import { createAccessService } from '../../application/project-access';

export interface BootstrapCredentials {
  readonly projectId: string;
  readonly token: string;
  readonly principalId: string;
}

const digest = (credential: string) => createHash('sha256').update(credential).digest();

export function createBootstrapAccess(config: BootstrapCredentials) {
  const expected = digest(config.token);
  return createAccessService({
    async authenticate(credential, projectId) {
      if (!credential || !timingSafeEqual(digest(credential), expected)) {
        throw new ApplicationError({
          code: 'AUTH_REQUIRED', category: 'unauthenticated',
          safeMessage: '访问凭据无效，请重新连接项目。', retryable: false,
        });
      }
      if (projectId !== config.projectId) {
        throw new ApplicationError({
          code: 'PROJECT_FORBIDDEN', category: 'forbidden',
          safeMessage: '没有该项目的访问权限。', retryable: false,
        });
      }
      return { projectId, workspaceId: config.projectId, principalId: config.principalId };
    },
  });
}
