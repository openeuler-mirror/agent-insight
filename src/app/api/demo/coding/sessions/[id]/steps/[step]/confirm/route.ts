import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { confirmDemoStep } from '@/lib/demo/coding/service';
import type { DemoStep } from '@/lib/demo/coding/types';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; step: string }> },
) {
  return demoResponse(req, 'demo-coding-step-confirm', async () => {
    const { id, step } = await params;
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    return { session: await confirmDemoStep(user, id, step as DemoStep, { skillVersion: body?.skillVersion }) };
  });
}
