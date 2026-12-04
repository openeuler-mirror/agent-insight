import { demoResponse, demoUser, withDemoDeviceOwner } from '@/lib/demo/coding/http';
import { reportDemoRun } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  return demoResponse(req, 'demo-coding-run-report', async () => {
    const { id, runId } = await params;
    const body = await req.json().catch(() => ({}));
    const report = (user: string, clientId: string | null) => reportDemoRun({
      user, sessionId: id, runId, result: body?.result, clientId,
    });
    const run = /^Bearer\s+dc_/i.test(req.headers.get('authorization') || '')
      ? await withDemoDeviceOwner(req, report)
      : await report(await demoUser(req, body?.user), null);
    return { run };
  }, true);
}
