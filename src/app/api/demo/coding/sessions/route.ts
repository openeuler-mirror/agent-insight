import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { createDemoSession } from '@/lib/demo/coding/service';
import { buildReadiness } from '@/lib/demo/coding/readiness';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return demoResponse(req, 'demo-coding-session-create', async () => {
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    const session = await createDemoSession(user, { clientId: body?.clientId });
    const readiness = await buildReadiness(user, session.clientId);
    return { session, readiness };
  });
}
