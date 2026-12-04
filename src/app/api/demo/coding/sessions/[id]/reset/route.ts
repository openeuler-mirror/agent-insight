import { demoDiagnosisResponse, demoUser } from '@/lib/demo/coding/http';
import { resetDemoSession } from '@/lib/demo/coding/cleanup';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoDiagnosisResponse(req, 'demo-coding-reset', async () => {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    return resetDemoSession(user, id, {
      deleteTraces: Boolean(body?.deleteTraces),
      confirm: body?.confirm,
    });
  });
}
