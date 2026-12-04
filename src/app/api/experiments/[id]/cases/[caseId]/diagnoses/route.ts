import { diagnosisRequestResponse, diagnosisUser } from '@/lib/diagnosis/http';
import { DiagnosisError, diagnosisRequest } from '@/lib/diagnosis/contracts';
import { AGENT_DEBUG_GENERATOR, lookupAgentDebugEvaluation, prepareAgentDebugEvaluation, submitAgentDebugEvaluation } from '@/lib/diagnosis/core-run';
import { listCoreDiagnoses } from '@/lib/storage-core/diagnosis-consumer';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; caseId: string }> };

export async function POST(request: Request, context: Context) {
  return diagnosisRequestResponse(request, async () => {
    const user = await diagnosisUser(request);
    const { id, caseId } = await context.params;
    const body = diagnosisRequest.parse(await request.json());
    if (body.preview) {
      return (await prepareAgentDebugEvaluation(id, caseId, body.resultIds)).preview;
    }
    if (!body.requestKey || !body.expectedInputHash) throw new DiagnosisError('请先预览并确认诊断输入', 400);

    const existing = await lookupAgentDebugEvaluation(id, caseId, body.resultIds, body.requestKey, body.expectedInputHash);
    if (existing && existing.status !== 'queued') return { runId: existing.id, status: existing.status };
    const prepared = await prepareAgentDebugEvaluation(id, caseId, body.resultIds);
    if (body.expectedInputHash !== prepared.preview.inputHash) throw new DiagnosisError('评测或执行已变化，请重新确认输入', 409);

    const { startRun } = await import('@/lib/diagnosis/runs');
    const { requireDiagnosisModel } = await import('@/lib/diagnosis/model');
    await requireDiagnosisModel(user);
    const run = existing ?? await submitAgentDebugEvaluation(prepared, body.requestKey);
    const local = await startRun(user, prepared.snapshot.execution.id, [], run.id, {
      snapshot: prepared.snapshot, previewHash: prepared.preview.inputHash, bundle: prepared.bundle,
    });
    return { runId: local.runId, status: local.status };
  });
}

export async function GET(request: Request, context: Context) {
  return diagnosisRequestResponse(request, async () => {
    const { id, caseId } = await context.params;
    const runs = await listCoreDiagnoses(id, caseId);
    return { runs: runs.filter(run => run.generator === AGENT_DEBUG_GENERATOR).map(run => ({
      id: run.id, status: run.status, createdAt: run.createdAt,
      href: '/agent-debug?runId=' + encodeURIComponent(run.id) })) };
  });
}
