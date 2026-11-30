import { createUiError } from '../../i18n/client-message';
import { requestResponse } from './json-request';

export interface CaseDiagnosisRun {
  id: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
}

interface CaseDiagnosisResult {
  id: string;
  evaluator: string;
  version?: string;
  score: number | null;
  summary?: string;
}

export interface CaseDiagnosisPreview {
  inputHash: string;
  snapshot: {
    input: string;
    actualOutput: string;
    referenceOutput: string | null;
    traceId?: string;
    interactionCount: number;
    results: CaseDiagnosisResult[];
    artifacts?: { id: string; name: string; digest: string; evaluationId?: string }[];
  };
}

export function createCaseDiagnosisApi(transport: typeof fetch = fetch) {
  function base(projectId: string, experimentId: string, caseId: string) {
    return '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis/experiments/' +
      encodeURIComponent(experimentId) + '/cases/' + encodeURIComponent(caseId) + '/diagnoses';
  }

  async function call<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
    const response = await requestResponse(transport, path, signal, init);
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') throw createUiError("web.errors.caseDiagnosis.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  return {
    list(projectId: string, id: string, caseId: string, signal?: AbortSignal) {
      return call<{ runs: CaseDiagnosisRun[]; candidates: CaseDiagnosisResult[] }>(base(projectId, id, caseId), signal);
    },
    preview(projectId: string, id: string, caseId: string, resultIds: string[], signal?: AbortSignal) {
      return call<CaseDiagnosisPreview>(base(projectId, id, caseId), signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resultIds, preview: true }),
      });
    },
    start(projectId: string, id: string, caseId: string, resultIds: string[], expectedInputHash: string, key: string, signal?: AbortSignal) {
      return call<{ id: string; state: CaseDiagnosisRun['state'] }>(base(projectId, id, caseId), signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ resultIds, expectedInputHash }),
      });
    },
  };
}
