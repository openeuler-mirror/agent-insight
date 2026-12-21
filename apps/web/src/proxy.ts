import { NextResponse, type NextRequest } from 'next/server';
import { pageLoginRedirect } from './lib/api/modules/project-auth/session';
import { getDeploymentProjectId } from './lib/shared/server/deployment-project';

export async function proxy(request: NextRequest) {
  const token = request.cookies.get('obs_session')?.value ?? request.cookies.get('ai_account_session')?.value;
  const destination = await pageLoginRedirect(request.nextUrl, token, {
    apiUrl: process.env.AGENT_INSIGHT_API_URL ?? 'http://127.0.0.1:4310',
    projectId: getDeploymentProjectId(),
  });
  if (!destination) return NextResponse.next();
  const response = NextResponse.redirect(new URL(destination, request.url));
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export const config = {
  matcher: [
    '/accessconfig/client',
    '/accessconfig/install',
    '/agents',
    '/config/accounts',
    '/config/skills',
    '/dashboard',
    '/dataset/:path*',
    '/diagnosis/:path*',
    '/evaluation/:path*',
    '/experiments/:path*',
    '/metrics/:path*',
    '/modelconfig/:path*',
    '/observe/:path*',
    '/quality',
    '/skill-detail',
    '/skill-eval/:path*',
    '/skill-generator',
    '/skill-history',
    '/skill-opt/:path*',
    '/skill-workbench',
    '/skills',
    '/trace/:path*',
    '/usage',
    '/version-analysis',
    '/version-management',
  ],
};
