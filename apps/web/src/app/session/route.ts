import { getApiUrl } from '@/lib/shared/server/api-url';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { webLogger } from '@/lib/shared/server/platform-logger';
import { clearSession, exchangeSession } from '@/lib/api/modules/project-auth/session';

export async function POST(request: Request) {
  return exchangeSession(request, {
    logger: webLogger(),
    apiUrl: getApiUrl().href,
    projectId: getDeploymentProjectId(),
  });
}

export function DELETE(request: Request) {
  return clearSession(request, webLogger());
}
