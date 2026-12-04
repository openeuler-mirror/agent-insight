import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { getDemoSessionView, getDemoSkillComparison, publishDemoOptimization } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoResponse(req, 'demo-coding-optimize', async () => {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    const result = await publishDemoOptimization(user, id);
    return {
      ...result,
      skill: await getDemoSkillComparison(user, id),
      session: await getDemoSessionView(user, id),
    };
  });
}
