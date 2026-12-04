import { demoDiagnosisResponse, demoUser } from '@/lib/demo/coding/http';
import { getDemoSuggestions } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoDiagnosisResponse(req, 'demo-coding-suggestions', async () => {
    const { id } = await params;
    const url = new URL(req.url);
    const user = await demoUser(req, url.searchParams.get('user'));
    return getDemoSuggestions(user, id);
  });
}
