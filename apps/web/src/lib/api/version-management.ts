import { createUiError } from '../../i18n/client-message';
import { requestJson, requestResponse } from './json-request';

export type TagKind = 'version' | 'business';
export interface TraceTagDraft { name: string; description: string; kind: TagKind; color: string }
export interface TraceTag extends Omit<TraceTagDraft, 'description'> {
  id: string;
  description: string | null;
  usageCount: number;
}

export function createVersionManagementApi(transport: typeof fetch = fetch) {
  const tagsPath = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/tags`;
  const invalidData = () => createUiError("web.errors.versionManagement.apiResponseError", "WEB_API_RESPONSE_ERROR");
  return {
    async tags(projectId: string, signal?: AbortSignal) {
      const body = await requestJson(transport, tagsPath(projectId), signal) as { items?: TraceTag[] } | undefined;
      if (!Array.isArray(body?.items)) throw invalidData();
      return body.items;
    },
    async save(projectId: string, draft: TraceTagDraft, id?: string, signal?: AbortSignal) {
      const path = id === undefined ? tagsPath(projectId) : `${tagsPath(projectId)}/${encodeURIComponent(id)}`;
      const response = await requestResponse(transport, path, signal, {
        method: id === undefined ? 'POST' : 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(draft),
      });
      const body = await response.json().catch(() => undefined);
      if (typeof body?.id !== 'string') throw invalidData();
      return body.id as string;
    },
    async remove(projectId: string, id: string, signal?: AbortSignal) {
      const response = await requestResponse(transport, `${tagsPath(projectId)}/${encodeURIComponent(id)}`, signal, { method: 'DELETE' });
      if (response.status !== 204) throw invalidData();
    },
  };
}
