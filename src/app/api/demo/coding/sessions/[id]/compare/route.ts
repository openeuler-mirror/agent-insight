import { demoDiagnosisResponse, demoUser } from '@/lib/demo/coding/http';
import { compareDemoSession } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoDiagnosisResponse(req, 'demo-coding-compare', async () => {
    const { id } = await params;
    const url = new URL(req.url);
    const user = await demoUser(req, url.searchParams.get('user'));
    return {
      comparison: await compareDemoSession(user, id, {
        baselineRunId: url.searchParams.get('baselineRunId'),
        round1RunId: url.searchParams.get('round1RunId'),
        round2RunId: url.searchParams.get('round2RunId'),
      }),
    };
  });
}
