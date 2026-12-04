import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { reportDemoRun } from '@/lib/demo/coding/service';
import { authenticateDevice } from '@/lib/reliability/client-registry';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  return demoResponse(req, 'demo-coding-run-report', async () => {
    const { id, runId } = await params;
    const body = await req.json().catch(() => ({}));
    const hasDevice = /^Bearer\s+dc_/i.test(req.headers.get('authorization') || '');
    const identity = hasDevice
      ? await authenticateDevice(req)
      : { user: await demoUser(req, body?.user), clientId: null as string | null };
    return {
      run: await reportDemoRun({
        user: identity.user,
        sessionId: id,
        runId,
        result: body?.result,
        clientId: identity.clientId,
      }),
    };
  });
}
