import { NextResponse, type NextRequest } from 'next/server';
import { traceLoginRedirect } from './lib/api/session';
import { getDeploymentProjectId } from './lib/server/deployment-project';

export async function proxy(request: NextRequest) {
  const token = request.cookies.get('obs_session')?.value ?? request.cookies.get('ai_account_session')?.value;
  const destination = await traceLoginRedirect(request.nextUrl, token, {
    apiUrl: process.env.AGENT_INSIGHT_API_URL ?? 'http://127.0.0.1:4310',
    projectId: getDeploymentProjectId(),
  });
  if (!destination) return NextResponse.next();
  const response = NextResponse.redirect(new URL(destination, request.url));
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export const config = { matcher: '/trace/:path*' };
