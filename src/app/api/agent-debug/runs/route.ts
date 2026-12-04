import { randomUUID } from 'node:crypto';
import { compatibilityFailure } from '@/lib/storage-core/compat';
import { requireCoreExperimentContext, withCoreExperiments } from '@/lib/storage-core/experiments';
import { artifactFiles, type Artifact, checkAccess, deleteHistoryRuns, originalEvent, findVisibleRuns, describeAgentDebugPortrait, describeAgentDebugTree, getRun, getRunActivity, getModeNames, getRunTreeSnapshot, getTracePortrait, history, listRuns, readArtifact, readCandidateProgress, readRunInput, resolveTraceTask, startRun, stopRun, uuid } from '@/lib/diagnosis/runs';
import { AGENT_DEBUG_GENERATOR, readAgentDebugCoreRun } from '@/lib/diagnosis/core-run';
import { exportAgentDebugTraceBundle, readAgentDebugExecution } from '@/lib/diagnosis/core-trace';
import { readTraceSource } from '@/lib/diagnosis/trace-portrait';
import { contentHash, DiagnosisError } from '@/lib/diagnosis/contracts';

export const dynamic = 'force-dynamic';

function failure(error: unknown) {
  if (error instanceof DiagnosisError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
  if (error && typeof error === 'object' && 'status' in error) return compatibilityFailure(error);
  const message = error instanceof Error ? error.message : '请求失败';
  const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT' || /not found/i.test(message);
  return Response.json({ error: missing ? '找不到轨迹或诊断记录' : message }, { status: missing ? 404 : 400 });
}

export async function POST(request: Request) {
  try { return await withCoreExperiments(request, () => postRun(request)); }
  catch (error) { return failure(error); }
}

async function postRun(request: Request) {
  const username = requireCoreExperimentContext().actor.username;
  try {
    const params = new URL(request.url).searchParams;
    const action = params.get('action');
    if (action === 'delete-history') {
      const { runIds } = await request.json() ?? {};
      if (!Array.isArray(runIds) || !runIds.length || !runIds.every(id => typeof id === 'string' && uuid.test(id))) {
        throw new Error('请选择有效的诊断记录');
      }
      const result = deleteHistoryRuns(username, runIds);
      return result ? Response.json(result) :
        Response.json({ error: '所选记录包含运行中的诊断，请先终止或等待完成。' }, { status: 409 });
    }
    if (action === 'stop') {
      const runId = params.get('runId') || '';
      const run = getRun(username, runId);
      await checkAccess([run.executionId, run.rootId]);
      const stopped = stopRun(username, runId);
      if (!stopped) return Response.json({ error: '运行任务不在当前服务中，无法确认终止' }, { status: 409 });
      return Response.json(stopped, { status: stopped.status === 'stopping' ? 202 : 200 });
    }
    if (action) throw new Error('未知的诊断操作');
    const { executionId, anchors = [], runId = randomUUID() } = await request.json();
    if (typeof executionId !== 'string' || !executionId.trim() || !Array.isArray(anchors)
      || !anchors.every(i => Number.isSafeInteger(i) && i >= 0) || typeof runId !== 'string' || !uuid.test(runId)) {
      throw new Error('请输入有效的轨迹 ID 和诊断步序');
    }
    return Response.json(await startRun(username, executionId.trim(), [...new Set<number>(anchors)], runId), { status: 202 });
  } catch (error) { return failure(error); }
}
export async function GET(request: Request) {
  try { return await withCoreExperiments(request, () => getRunsResponse(request)); }
  catch (error) { return failure(error); }
}

async function getRunsResponse(request: Request) {
  const username = requireCoreExperimentContext().actor.username;
  const params = new URL(request.url).searchParams;
  const id = params.get('runId');
  try {
    const taskId = params.get('taskId');
    if (!id && taskId) return Response.json({ executionId: await resolveTraceTask(taskId) });
    if (!id && params.get('modeNames') === '1') {
      return Response.json(await getModeNames(), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (!id && params.get('list') === '1') {
      return Response.json(await listRuns(username), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (!id) {
      const executionId = params.get('executionId') || '';
      await checkAccess([executionId]);
      return Response.json(await findVisibleRuns(history(username, executionId)));
    }
    let run;
    try { run = getRun(username, id); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return await publishedCoreResult(id, params);
    }
    await checkAccess([run.executionId, run.rootId]);
    if (params.get('input') === '1') {
      return Response.json(await readRunInput(username, id), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (params.get('portrait') === '1') {
      return Response.json(await getTracePortrait(username, id), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (params.get('tree') === '1') {
      return Response.json(await getRunTreeSnapshot(username, id), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (params.get('activity') === '1') {
      return Response.json(await getRunActivity(username, id), { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (params.has('step')) {
      const step = params.get('step') || '';
      if (!/^\d+$/.test(step)) throw new Error('无效步序');
      return Response.json(await originalEvent(username, id, Number(step)));
    }
    const key = params.get('artifact');
    if (!key) return Response.json({ ...run, candidateProgress: await readCandidateProgress(username, run) });
    if (!Object.hasOwn(artifactFiles, key)) throw new Error('未知产物');
    const value = await readArtifact(username, id, key as Artifact);
    return new Response(value, { headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) { return failure(error); }
}

async function publishedCoreResult(id: string, params: URLSearchParams) {
  const run = await readAgentDebugCoreRun(id);
  if (run.generator !== AGENT_DEBUG_GENERATOR || !run.snapshot || !run.experiment_id || !run.case_id) {
    throw new DiagnosisError('找不到诊断记录', 404);
  }
  const report = run.report;
  const artifacts = report?.schema === 'agent-debug' ? report.artifacts : {};
  const executionId = run.snapshot.execution.id;
  const rootId = report?.rootId ?? executionId;
  await checkAccess([executionId, rootId]);
  const status = run.status === 'pending' ? 'queued' : run.status === 'cancelled' ? 'stopped' : run.status;
  const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
  if (params.get('input') === '1') {
    const { interactions: _interactions, skills, ...evaluation } = run.snapshot;
    return Response.json({ evaluation, skills: skills.map(skill => ({ ...skill, files: null })) }, noStore);
  }
  if (params.get('activity') === '1') return Response.json([], noStore);
  const key = params.get('artifact');
  if (key) {
    if (Object.hasOwn(artifacts, key)) return Response.json(artifacts[key as keyof typeof artifacts], noStore);
    throw new DiagnosisError('找不到诊断产物', 404);
  }
  if (params.get('portrait') === '1' || params.get('tree') === '1' || params.has('step')) {
    if (!artifacts.trajectory || !report?.bundleHash) throw new DiagnosisError('找不到诊断轨迹', 404);
    const bundle = await exportAgentDebugTraceBundle(executionId);
    if (contentHash({ ...bundle, exportedAt: undefined }) !== report.bundleHash) {
      throw new DiagnosisError('轨迹已在诊断后更新，无法查看本次引用的原始步骤', 409);
    }
    if (params.get('portrait') === '1') return Response.json(await describeAgentDebugPortrait(bundle, artifacts.trajectory, null), noStore);
    if (params.get('tree') === '1') {
      return Response.json(describeAgentDebugTree(bundle, (await readAgentDebugExecution({ executionId })).execution, executionId), noStore);
    }
    const step = params.get('step') ?? '';
    if (!/^\d+$/.test(step)) throw new DiagnosisError('无效步序', 400);
    const refs = artifacts.trajectory.events.find(event => event.step_index === Number(step))?.meta?.source_refs ?? [];
    if (!refs.length) throw new DiagnosisError('无对应的原始事件', 404);
    return Response.json(refs.map(ref => ({
      ...ref, ...readTraceSource(bundle.executions.find(node => node.execution.id === ref.executionId)?.session, ref),
    })), noStore);
  }
  return Response.json({
    runId: run.id, executionId, rootId, status, anchors: [], createdAt: run.createdAt,
    evaluation: { experimentId: run.experiment_id, caseId: run.case_id },
    startedAt: report?.startedAt, finishedAt: run.completedAt ? Date.parse(run.completedAt) : undefined,
    sourceHash: report?.sourceHash, auditTraceTaskId: report?.auditTraceTaskId, error: run.errorMessage,
    ready: Object.keys(artifacts),
  }, noStore);
}
