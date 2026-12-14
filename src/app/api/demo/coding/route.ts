import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { getCurrentDemoSession } from '@/lib/demo/coding/service';
import { buildReadiness } from '@/lib/demo/coding/readiness';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return demoResponse(req, 'demo-coding', async () => {
    const url = new URL(req.url);
    const user = await demoUser(req, url.searchParams.get('user'));
    const session = await getCurrentDemoSession(user);
    const readiness = await buildReadiness(user, session?.clientId || null);
    return { session, readiness };
  });
}
