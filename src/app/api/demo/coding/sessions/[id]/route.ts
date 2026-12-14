import { demoResponse, demoUser } from '@/lib/demo/coding/http';
import { getDemoSessionView } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoResponse(req, 'demo-coding-session', async () => {
    const { id } = await params;
    const url = new URL(req.url);
    const user = await demoUser(req, url.searchParams.get('user'));
    return { session: await getDemoSessionView(user, id) };
  });
}
