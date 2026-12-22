import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';
import { createOptimizationClient, type ExternalVerificationResult, type OptimizationSkill, type SkillFileMetadata, type SkillVersionSummary } from './optimization';

export interface SkillLog {
  id: string;
  createdAt?: string;
  traceId?: string;
  query?: string;
  result?: string;
  reason?: string;
  version?: number;
  routingStatus: 'matched' | 'missed' | 'unexpected' | 'not_applicable';
  outcomeStatus: 'available' | 'pending' | 'missing';
  score?: number;
  agent?: string;
  durationMs?: number;
  runStatus?: 'success' | 'failed' | 'pending' | 'unknown';
}

export interface SkillLogs {
  items: SkillLog[];
  total?: number;
  nextCursor?: string;
}

export interface SkillDirectoryFile {
  file: File;
  path: string;
}

export type SkillFlow =
  | { parsed: false }
  | {
    parsed: true;
    flow: {
      steps: { id: string; name: string; description: string; type: 'action' | 'decision' | 'output';
        controlFlowType?: 'required' | 'conditional' | 'loop' | 'optional' | 'handoff' }[];
      branches?: { condition: string; trueStepId: string; falseStepId: string }[];
      summary?: string;
    };
    parsedAt?: string;
    mermaidCode?: string;
  };

export interface EnterpriseSyncResult {
  totalSkills: number;
  successCount: number;
  failedCount: number;
  results: { skillName: string; success: boolean; version?: number; error?: ApiError }[];
}

export interface EnterpriseSyncStatus {
  enabled: boolean;
  isSyncing: boolean;
  lastResult?: EnterpriseSyncResult | null;
}

export function skillDirectoryForm(files: readonly SkillDirectoryFile[]): FormData {
  const seen = new Set<string>();
  const folder = files[0]?.path.split('/')[0];
  const form = new FormData();
  for (const { file, path } of files) {
    const parts = path.split('/');
    if (parts.length < 2 || parts[0] !== folder || seen.has(path) ||
        parts.some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f\u007f]/u.test(part))) {
      throw createUiError("web.errors.skillLibrary.invalidSkillDirectory", "WEB_INVALID_SKILL_DIRECTORY");
    }
    seen.add(path);
    form.append('files', file);
    form.append('paths', path);
  }
  if (!seen.has(`${folder}/SKILL.md`)) {
    throw createUiError("web.errors.skillLibrary.invalidSkillDirectory.2", "WEB_INVALID_SKILL_DIRECTORY");
  }
  return form;
}

export function createSkillLibraryClient(transport: typeof fetch = fetch) {
  const optimization = createOptimizationClient(transport);
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/optimization/skills`;
  const skillPath = (projectId: string, name: string) => {
    if (!name || name === '.' || name === '..') throw createUiError("web.errors.skillLibrary.invalidSkillName", "WEB_INVALID_SKILL_NAME");
    return `${base(projectId)}/${encodeURIComponent(name)}`;
  };
  const versionPath = (projectId: string, name: string, version: number) => `${skillPath(projectId, name)}/versions/${version}`;
  const responseError = () => createUiError("web.errors.skillLibrary.apiResponseError", "WEB_API_RESPONSE_ERROR");

  async function readVersion(response: Response) {
    const result = await response.json().catch(() => null) as { name?: string; version?: number } | null;
    if (typeof result?.name !== 'string' || typeof result.version !== 'number' ||
        !Number.isSafeInteger(result.version) || result.version < 0) throw responseError();
    return { name: result.name, version: result.version };
  }

  async function remove(path: string, signal?: AbortSignal) {
    const response = await requestResponse(transport, path, signal, { method: 'DELETE' });
    if (response.status !== 204) throw responseError();
  }

  async function post(path: string, input: object, signal?: AbortSignal) {
    return requestResponse(transport, path, signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
  }

  function readFlow(body: unknown): SkillFlow {
    const state = body as SkillFlow | null;
    if (state?.parsed === false || (state?.parsed === true && Array.isArray(state.flow?.steps))) return state;
    throw responseError();
  }

  return {
    listSkills: optimization.listSkills,
    async listCatalog(projectId: string, signal: AbortSignal) {
      const items = new Map<string, OptimizationSkill>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        signal.throwIfAborted();
        const page = await optimization.listSkills(projectId, signal, cursor, { pageSize: 100 });
        if (!Array.isArray(page.items) || (page.nextCursor && cursors.has(page.nextCursor))) {
          throw createUiError('web.errors.optimization.apiResponseError.3', 'WEB_API_RESPONSE_ERROR');
        }
        for (const item of page.items) if (!items.has(item.name)) items.set(item.name, item);
        cursor = page.nextCursor;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return [...items.values()];
    },
    getVersion: optimization.getVersion,
    listVersionStatistics: optimization.listVersionStatistics,
    getFile: optimization.getFile,
    async getSkill(projectId: string, name: string, signal?: AbortSignal, selection?: {
      sourceOwner: string | null; previewVersion?: number;
    }): Promise<OptimizationSkill & { files?: SkillFileMetadata[] }> {
      const query = new URLSearchParams({ name });
      if (selection) {
        query.set('sourceOwner', selection.sourceOwner ?? '');
        if (selection.previewVersion !== undefined) query.set('previewVersion', String(selection.previewVersion));
      }
      const body = await requestJson(transport, `${base(projectId)}/by-name?${query}`, signal) as Partial<OptimizationSkill & { files?: SkillFileMetadata[] }> | null;
      if (body?.name !== name || typeof body.description !== 'string' || !Number.isSafeInteger(body.activeVersion) ||
          (body.activeVersion ?? -1) < 0 || !Array.isArray(body.versions)) throw responseError();
      return body as OptimizationSkill & { files?: SkillFileMetadata[] };
    },
    async listLogs(projectId: string, name: string, signal?: AbortSignal, cursor?: string, version?: number, limit = 50): Promise<SkillLogs> {
      const query = new URLSearchParams({ skill: name, limit: String(limit), ...(cursor && { cursor }) });
      if (version !== undefined) query.set('version', String(version));
      const body = await requestJson(transport, `${base(projectId)}/logs?${query}`, signal) as Partial<SkillLogs> | null;
      if (!Array.isArray(body?.items) || (body.nextCursor !== undefined && typeof body.nextCursor !== 'string')) throw responseError();
      return body as SkillLogs;
    },
    async upload(projectId: string, files: readonly SkillDirectoryFile[], targetSkillName?: string, signal?: AbortSignal) {
      const body = skillDirectoryForm(files);
      if (targetSkillName) body.set('targetSkillName', targetSkillName);
      return readVersion(await requestResponse(transport, base(projectId) + '/upload', signal, { method: 'POST', body }));
    },
    async createVersion(projectId: string, name: string, content: string, changeLog: string, signal?: AbortSignal) {
      return readVersion(await post(skillPath(projectId, name) + '/versions', { content, changeLog }, signal));
    },
    async recordExternalVerification(projectId: string, name: string, version: number, result: ExternalVerificationResult, signal?: AbortSignal) {
      const response = await post(versionPath(projectId, name, version) + '/verification', { result }, signal);
      const body = await response.json().catch(() => null) as SkillVersionSummary | null;
      if (body?.version !== version || body.externalVerification?.status !== result) throw responseError();
      return body;
    },
    async activate(projectId: string, name: string, version: number, signal?: AbortSignal) {
      return readVersion(await post(skillPath(projectId, name) + '/activate', { version }, signal));
    },
    async toggle(projectId: string, name: string, isUploaded: boolean, signal?: AbortSignal) {
      const response = await post(skillPath(projectId, name) + '/toggle', { isUploaded }, signal);
      if (response.status !== 204) throw responseError();
    },
    deleteSkill(projectId: string, name: string, signal?: AbortSignal) {
      return remove(base(projectId) + '?' + new URLSearchParams({ name }), signal);
    },
    deleteVersion(projectId: string, name: string, version: number, signal?: AbortSignal) {
      return remove(versionPath(projectId, name, version), signal);
    },
    async download(projectId: string, name: string, version: number, signal?: AbortSignal): Promise<Blob> {
      const response = await requestResponse(transport, versionPath(projectId, name, version) + '/download', signal);
      if (!response.headers.get('Content-Type')?.toLowerCase().startsWith('application/zip')) throw responseError();
      return response.blob();
    },
    async getFlow(projectId: string, name: string, version: number, signal?: AbortSignal): Promise<SkillFlow> {
      return readFlow(await requestJson(transport, versionPath(projectId, name, version) + '/parse-flow', signal));
    },
    async parseFlow(projectId: string, name: string, version: number, signal?: AbortSignal): Promise<SkillFlow> {
      const response = await post(versionPath(projectId, name, version) + '/parse-flow', {}, signal);
      return readFlow(await response.json().catch(() => null));
    },
    async publishGenerated(projectId: string, sessionId: string, signal?: AbortSignal) {
      const response = await post(base(projectId) + '/publish', { sessionId }, signal);
      const body = await response.json().catch(() => null) as
        { skill?: { name?: string }; version?: { version?: number }; isNewSkill?: boolean } | null;
      if (typeof body?.skill?.name !== 'string' || typeof body.version?.version !== 'number' ||
          !Number.isSafeInteger(body.version.version) || body.version.version < 0 || typeof body.isNewSkill !== 'boolean') throw responseError();
      return { name: body.skill.name, version: body.version.version, isNewSkill: body.isNewSkill };
    },
    async enterpriseSyncStatus(projectId: string, signal?: AbortSignal): Promise<EnterpriseSyncStatus> {
      const status = await requestJson(transport, base(projectId) + '/sync-enterprise', signal) as EnterpriseSyncStatus | null;
      if (typeof status?.enabled !== 'boolean' || typeof status.isSyncing !== 'boolean') throw responseError();
      return status;
    },
    async syncEnterprise(projectId: string, signal?: AbortSignal): Promise<EnterpriseSyncResult> {
      const response = await requestResponse(transport, base(projectId) + '/sync-enterprise', signal, { method: 'POST' });
      const result = await response.json().catch(() => null) as EnterpriseSyncResult | null;
      if (!result || ![result.totalSkills, result.successCount, result.failedCount].every(value => Number.isSafeInteger(value) && value >= 0) ||
          !Array.isArray(result.results)) throw responseError();
      return result;
    },
  };
}
