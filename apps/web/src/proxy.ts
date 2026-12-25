import { NextResponse, type NextRequest } from 'next/server';
import { pageLoginRedirect } from './lib/api/modules/project-auth/session';
import { getApiUrl } from './lib/shared/server/api-url';
import { getDeploymentProjectId } from './lib/shared/server/deployment-project';

export async function proxy(request: NextRequest) {
  const api = getApiUrl();
  const { pathname, search } = request.nextUrl;
  // The API handles its own authentication, including requests without a browser session.
  if (pathname === '/install' || pathname === '/v1' || pathname.startsWith('/v1/')) {
    api.pathname = api.pathname.replace(/\/$/, '') + pathname;
    api.search = search;
    return NextResponse.rewrite(api);
  }

  const token = request.cookies.get('obs_session')?.value ?? request.cookies.get('ai_account_session')?.value;
  const destination = await pageLoginRedirect(request.nextUrl, token, {
    apiUrl: api.href,
    projectId: getDeploymentProjectId(),
  });
  if (!destination) return NextResponse.next();
  const response = NextResponse.redirect(new URL(destination, request.url));
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export const config = {
  matcher: [
    '/install',
    '/v1/:path*',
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
