import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { runDemoDiagnosis } from '@/lib/demo/coding/diagnosis';
import { beginDemoStep, getDemoSessionView } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoResponse('demo-coding-diagnose', async () => {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    await beginDemoStep(user, id, 'diagnose');
    const result = await runDemoDiagnosis(user, id, { reuse: body?.reuse !== false });
    return { ...result, session: await getDemoSessionView(user, id) };
  });
}
