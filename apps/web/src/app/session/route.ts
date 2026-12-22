import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { webLogger } from '@/lib/shared/server/platform-logger';
import { clearSession, exchangeSession } from '@/lib/api/modules/project-auth/session';

export async function POST(request: Request) {
  return exchangeSession(request, {
    logger: webLogger(),
    apiUrl: process.env.AGENT_INSIGHT_API_URL ?? 'http://127.0.0.1:4310',
    projectId: getDeploymentProjectId(),
  });
}

export function DELETE(request: Request) {
  return clearSession(request, webLogger());
}
