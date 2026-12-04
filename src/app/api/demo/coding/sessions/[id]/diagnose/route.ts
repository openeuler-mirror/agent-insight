import { demoDiagnosisResponse, demoUser } from '@/lib/demo/coding/http';
import { pollDemoDiagnosis, startDemoDiagnosis } from '@/lib/demo/coding/diagnosis';
import { beginDemoStep, failDemoStep, getDemoSessionView, toDemoError } from '@/lib/demo/coding/service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoDiagnosisResponse(req, 'demo-coding-diagnose', async () => {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const user = await demoUser(req, body?.user);
    await beginDemoStep(user, id, 'diagnose');
    try {
      const result = await startDemoDiagnosis(user, id);
      return { ...result, session: await getDemoSessionView(user, id) };
    } catch (error) {
      const failure = toDemoError(error);
      await failDemoStep(user, id, 'diagnose', failure.code, failure.message).catch(() => {});
      throw failure;
    }
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return demoDiagnosisResponse(req, 'demo-coding-diagnosis-status', async () => {
    const { id } = await params;
    const user = await demoUser(req, new URL(req.url).searchParams.get('user'));
    const result = await pollDemoDiagnosis(user, id);
    return { ...result, session: await getDemoSessionView(user, id) };
  });
}
