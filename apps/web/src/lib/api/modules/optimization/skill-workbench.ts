import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { DiagnosisOptimizationRun } from './skill-optimization-session';
import { skillDirectoryForm, type SkillDirectoryFile } from './skill-library';

export type WorkbenchView = 'detail' | 'evaluation' | 'experiment' | 'optimization';

export interface WorkbenchTask {
  id: string;
  type: string;
  status: string;
  skillName?: string | null;
  version?: number | null;
  targetRef?: string | null;
  progress?: { stage?: string; percent?: number };
  repairProgress?: {
    attempt: number; batch: number; batches: number; recovery?: 'length' | 'format' | 'anchor';
    stage: 'editing' | 'checking' | 'finished' | 'failed'; issueCount: number; changedFiles?: number;
    calls: { model: string; durationMs: number; maxOutputTokens?: number; finishReason?: string;
      result: 'completed' | 'truncated' | 'failed'; inputTokens?: number; outputTokens?: number;
      reasoningTokens?: number; totalTokens?: number }[];
  };
  resultType?: string | null;
  resultId?: string | null;
  errorMessage?: string | null;
  errorCode?: string;
  errorId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkbenchSessionSummary {
  id: string;
  title: string;
  skillName: string | null;
  workVersion: number | null;
  diagnosisId?: string;
  source: 'generated' | 'uploaded' | 'management' | null;
  stage: 'empty' | 'preparing' | 'ready' | 'busy';
  updatedAt: string;
}

export interface WorkbenchSession extends WorkbenchSessionSummary {
  activeView?: WorkbenchView;
  generatorSessionId?: string;
  optSessionId?: string;
  files: Record<string, string>;
  messages: { id: string; role: string; content: string }[];
  tasks: WorkbenchTask[];
}

function isSummary(row: Partial<WorkbenchSessionSummary> | null): row is WorkbenchSessionSummary {
  return typeof row?.id === 'string' && typeof row.title === 'string' && typeof row.updatedAt === 'string' &&
    (row.skillName === null || typeof row.skillName === 'string') && (row.workVersion === null || Number.isInteger(row.workVersion)) &&
    (row.source === null || row.source === 'generated' || row.source === 'uploaded' || row.source === 'management') &&
    ['empty', 'preparing', 'ready', 'busy'].some(stage => row.stage === stage);
}

function responseError() {
  return createUiError("web.errors.skillWorkbench.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

export function createSkillWorkbenchClient(transport: typeof fetch = fetch) {
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/optimization`;
  const sessions = (projectId: string) => base(projectId) + '/skill-workbench/sessions';
  const sessionPath = (projectId: string, id: string) => {
    if (!id || id === '.' || id === '..') throw createUiError("web.errors.skillWorkbench.invalidSessionId", "WEB_INVALID_SESSION_ID");
    return sessions(projectId) + '/' + encodeURIComponent(id);
  };

  function readSession(input: unknown, id?: string): WorkbenchSession {
    const body = input as { session?: Partial<WorkbenchSession> } | null;
    const session = body?.session;
    if (!session || (id !== undefined && session.id !== id) || !session.files || Array.isArray(session.files) ||
        typeof session.files !== 'object' || !Object.values(session.files).every(content => typeof content === 'string') ||
        !Array.isArray(session.messages) || !Array.isArray(session.tasks) || !isSummary(session)) throw responseError();
    return session as WorkbenchSession;
  }

  function json(method: 'POST' | 'PUT' | 'PATCH', data: object): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
  }

  async function write(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    const response = await requestResponse(transport, path, signal, init);
    return response.json().catch(() => null);
  }

  return {
    async listSessions(projectId: string, signal?: AbortSignal, diagnosisId?: string): Promise<WorkbenchSessionSummary[]> {
      const query = new URLSearchParams({ kind: 'workbench', ...(diagnosisId && { diagnosisId }) });
      const body = await requestJson(transport, base(projectId) + '/skill-sessions?' + query, signal) as {
        kind?: unknown; sessions?: WorkbenchSessionSummary[];
      } | null;
      if (body?.kind !== 'workbench' || !Array.isArray(body.sessions) || !body.sessions.every(isSummary)) throw responseError();
      return body.sessions;
    },
    async getSession(projectId: string, id: string, signal?: AbortSignal): Promise<WorkbenchSession> {
      return readSession(await requestJson(transport, sessionPath(projectId, id), signal), id);
    },
    async setView(projectId: string, id: string, activeView: WorkbenchView, signal?: AbortSignal): Promise<WorkbenchSession> {
      const session = readSession(await write(sessionPath(projectId, id), json('PATCH', { activeView }), signal), id);
      if (session.activeView !== activeView) throw responseError();
      return session;
    },
    async create(projectId: string, title: string, signal?: AbortSignal): Promise<WorkbenchSession> {
      return readSession(await write(sessions(projectId), json('POST', { title }), signal));
    },
    async bind(projectId: string, id: string, skillName: string, version: number, signal?: AbortSignal): Promise<WorkbenchSession> {
      return readSession(await write(sessionPath(projectId, id) + '/context', json('PUT', { skillName, version }), signal), id);
    },
    async upload(projectId: string, id: string, files: readonly SkillDirectoryFile[], signal?: AbortSignal): Promise<WorkbenchSession> {
      const body = skillDirectoryForm(files);
      return readSession(await write(sessionPath(projectId, id) + '/upload', { method: 'POST', body }, signal), id);
    },
    async publish(projectId: string, id: string, confirmed: boolean, signal?: AbortSignal): Promise<WorkbenchSession> {
      return readSession(await write(sessionPath(projectId, id) + '/publish', json('POST', { confirmed }), signal), id);
    },
    async beginGeneration(projectId: string, id: string, signal?: AbortSignal) {
      const body = await write(sessionPath(projectId, id) + '/generation', json('POST', {}), signal) as
        { generatorSessionId?: string; session?: WorkbenchSession } | null;
      if (!body?.generatorSessionId || typeof body.generatorSessionId !== 'string') throw responseError();
      return { generatorSessionId: body.generatorSessionId, session: readSession(body, id) };
    },
    async syncGeneration(projectId: string, id: string, signal?: AbortSignal): Promise<WorkbenchSession> {
      return readSession(await write(sessionPath(projectId, id) + '/generation', json('POST', { action: 'sync' }), signal), id);
    },
    async getGeneration(projectId: string, id: string, signal?: AbortSignal): Promise<string> {
      const body = await requestJson(transport, sessionPath(projectId, id) + '/generation', signal) as
        { generation?: { id?: string } } | null;
      if (!body?.generation?.id || typeof body.generation.id !== 'string') throw responseError();
      return body.generation.id;
    },
    async importDiagnosisPlan(projectId: string, diagnosisId: string, skill: { id: string; revision: string; digest: string },
      selection: { findings: number[]; constraints?: string }, signal?: AbortSignal) {
      return readSession(await write(sessions(projectId), json('POST', { diagnosisId, skill, selection }), signal));
    },
    async diagnosisOptimization(projectId: string, id: string, action:
      { action: 'execute-diagnosis-plan'; planId: string } | { action: 'cancel-diagnosis-run'; runId: string }, signal?: AbortSignal) {
      const body = await write(sessionPath(projectId, id) + '/optimization', json('POST', action), signal) as
        { run?: DiagnosisOptimizationRun } | null;
      if (!body?.run?.id || !Array.isArray(body.run.events)) throw responseError();
      return body.run;
    },
    async beginOptimization(projectId: string, id: string, signal?: AbortSignal) {
      const body = await write(sessionPath(projectId, id) + '/optimization', json('POST', {}), signal) as
        { optSessionId?: string; session?: WorkbenchSession } | null;
      if (!body?.optSessionId || typeof body.optSessionId !== 'string') throw responseError();
      return { optSessionId: body.optSessionId, session: readSession(body, id) };
    },
    async repairStaticQuality(projectId: string, id: string, staticEvaluationId: string, key: string, signal?: AbortSignal) {
      const body = await write(sessionPath(projectId, id) + '/optimization', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ action: 'repair-static-quality', staticEvaluationId }),
      }, signal) as { optSessionId?: string; task?: WorkbenchTask; reused?: boolean } | null;
      if (!body?.optSessionId || typeof body.optSessionId !== 'string' || !body.task?.id ||
          body.task.type !== 'optimization' || typeof body.reused !== 'boolean') throw responseError();
      return { optSessionId: body.optSessionId, task: body.task, reused: body.reused, session: readSession(body, id) };
    },
    async getOptimization(projectId: string, id: string, signal?: AbortSignal): Promise<string> {
      const body = await requestJson(transport, sessionPath(projectId, id) + '/optimization', signal) as
        { optimization?: { id?: string } } | null;
      if (!body?.optimization?.id || typeof body.optimization.id !== 'string') throw responseError();
      return body.optimization.id;
    },
    async syncOptimization(projectId: string, id: string, signal?: AbortSignal): Promise<WorkbenchSession> {
      const body = await write(sessionPath(projectId, id) + '/optimization', json('POST', {
        action: 'sync', sourceKind: 'user',
      }), signal);
      return readSession(body, id);
    },
    async saveDiagnosisCandidate(projectId: string, id: string, signal?: AbortSignal) {
      const body = await write(sessionPath(projectId, id) + '/optimization', json('POST', {
        action: 'sync', sourceKind: 'user',
      }), signal) as { record?: { id?: string } } | null;
      if (typeof body?.record?.id !== 'string') throw responseError();
      return body.record.id;
    },
    async cancelOptimization(projectId: string, id: string, taskId: string, signal?: AbortSignal): Promise<void> {
      const body = await write(sessionPath(projectId, id) + '/optimization', json('POST', { action: 'cancel', taskId }), signal) as
        { kind?: string } | null;
      if (body?.kind !== 'cancelling' && body?.kind !== 'settled') throw responseError();
    },
  };
}
