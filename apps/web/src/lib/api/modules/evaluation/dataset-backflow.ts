import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

export interface TraceCaseSource {
  traceId: string;
  revision?: string;
  spanId?: string;
}

export function traceCaseSourceKey({ traceId, spanId }: TraceCaseSource): string {
  return spanId ? `${traceId}:${spanId}` : traceId;
}

export interface BackflowField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'json';
}

export interface BackflowCase {
  values: Record<string, unknown>;
  source: TraceCaseSource;
}

export type BackflowDraft = BackflowCase & { source: TraceCaseSource & { revision: string }; warnings: string[] };

export interface BackflowDraftBatch {
  drafts: BackflowDraft[];
  failures: { source: TraceCaseSource; error: unknown }[];
}

export interface BackflowFieldMapping {
  key: string;
  source: 'input' | 'output' | 'trace' | 'none';
}
export type BackflowTarget = { mode: 'new'; name: string; description?: string; fields: BackflowField[] } |
  { mode: 'existing'; datasetId: string; revision: string; newFields?: BackflowField[] };

export interface BackflowResult {
  datasetId: string;
  revision: string;
  caseIds: string[];
  inserted: number;
  skippedDuplicates: number;
  addedFields: number;
}

export function createDatasetBackflowClient(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/evaluation/datasets';
  async function post(path: string, input: unknown, signal?: AbortSignal, key?: string): Promise<unknown> {
    const response = await requestResponse(transport, path, signal, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
      body: JSON.stringify(input),
    });
    return response.json().catch(() => undefined);
  }
  async function traceDraft(projectId: string, source: TraceCaseSource, signal?: AbortSignal): Promise<BackflowDraft> {
    const data = await post(base(projectId) + '/trace-drafts', source, signal) as Partial<BackflowDraft> | undefined;
    if (!data?.values || Array.isArray(data.values) || typeof data.values !== 'object' ||
      data.source?.traceId !== source.traceId || data.source.spanId !== source.spanId || typeof data.source.revision !== 'string' ||
      (source.revision && source.revision !== data.source.revision) || !Array.isArray(data.warnings)) {
      throw createUiError("web.errors.datasetBackflow.apiResponseError", "WEB_API_RESPONSE_ERROR");
    }
    return data as BackflowDraft;
  }
  return {
    traceDraft,
    async traceDrafts(projectId: string, sources: readonly TraceCaseSource[], signal?: AbortSignal): Promise<BackflowDraftBatch> {
      const batch: BackflowDraftBatch = { drafts: [], failures: [] };
      const concurrency = 3;
      for (let offset = 0; offset < sources.length; offset += concurrency) {
        signal?.throwIfAborted();
        const chunk = sources.slice(offset, offset + concurrency);
        const settled = await Promise.allSettled(chunk.map(source => traceDraft(projectId, source, signal)));
        signal?.throwIfAborted();
        settled.forEach((result, index) => {
          if (result.status === 'fulfilled') batch.drafts.push(result.value);
          else batch.failures.push({ source: chunk[index], error: result.reason });
        });
      }
      return batch;
    },
    async save(projectId: string, target: BackflowTarget, cases: BackflowCase[],
      fieldMappings: BackflowFieldMapping[],
      key: string, signal?: AbortSignal): Promise<BackflowResult> {
      if (cases.length < 1 || cases.length > 100) {
        throw createUiError("web.errors.datasetBackflow.datasetBackflowCount", "WEB_DATASET_BACKFLOW_COUNT");
      }
      const data = await post(base(projectId) + '/backflow', { target, cases, fieldMappings }, signal, key) as Partial<BackflowResult> | undefined;
      if (typeof data?.datasetId !== 'string' || typeof data.revision !== 'string' ||
        typeof data.inserted !== 'number' || typeof data.skippedDuplicates !== 'number' || !Array.isArray(data.caseIds)) {
        throw createUiError("web.errors.datasetBackflow.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
      }
      return data as BackflowResult;
    },
  };
}
