import type { DatasetDraft, DatasetVersion } from './evaluation';
import { requestResponse } from '../../shared/json-request';

export interface DatasetDraftSnapshot {
  baseRevision: string;
  revision: string;
  content: Pick<DatasetVersion, 'fields' | 'cases'>;
}

export function createDatasetDraftClient(transport: typeof fetch = fetch) {
  const draft = (projectId: string, id: string) => '/v1/projects/' + encodeURIComponent(projectId)
    + '/evaluation/datasets/' + encodeURIComponent(id) + '/draft';
  const matching = (revision: string) => ({ 'If-Match': '"' + revision + '"' });
  return {
    async get(projectId: string, id: string, signal?: AbortSignal) {
      return (await requestResponse(transport, draft(projectId, id), signal)).json() as Promise<{ draft: DatasetDraftSnapshot | null }>;
    },
    async save(projectId: string, id: string, baseRevision: string, revision: string, content: DatasetDraft, key: string, signal?: AbortSignal) {
      return (await requestResponse(transport, draft(projectId, id), signal, {
        method: 'PUT', headers: { ...matching(revision), 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ baseRevision, content }),
      })).json() as Promise<{ draft: DatasetDraftSnapshot }>;
    },
    async discard(projectId: string, id: string, revision: string, signal?: AbortSignal) {
      await requestResponse(transport, draft(projectId, id), signal, { method: 'DELETE', headers: matching(revision) });
    },
    async publish(projectId: string, id: string, revision: string, key: string, signal?: AbortSignal) {
      return (await requestResponse(transport, draft(projectId, id) + '/publish', signal, {
        method: 'POST', headers: { ...matching(revision), 'Idempotency-Key': key },
      })).json() as Promise<DatasetVersion>;
    },
  };
}
