import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { getDemoSkillComparison } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoResponse(req, 'demo-coding-skill-comparison', async () => {
    const { id } = await params;
    const user = await demoUser(req, new URL(req.url).searchParams.get('user'));
    return { skill: await getDemoSkillComparison(user, id) };
  });
}
