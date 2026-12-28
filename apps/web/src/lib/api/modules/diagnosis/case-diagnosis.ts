import { createUiError } from '../../../../i18n/client-message';
import { requestResponse } from '../../shared/json-request';

/** Source pages normalize their score display; diagnosis consumes stable result IDs. */
export interface CaseDiagnosisSelection {
  id: string;
  evaluator: { key: string };
  displayScore?: number;
}

export interface CaseDiagnosisRun {
  id: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
  inputHash?: string;
}

export interface CaseDiagnosisResult {
  id: string;
  evaluator: string;
  version?: string;
  score: number | null;
  summary?: string;
  evidence?: Record<string, unknown>;
  humanScore?: number | null;
  humanReason?: string | null;
}

// A benchmark without its official score can still have other completed evaluations.
// An explicit empty selection means the user deselected every score.
export function resolveCaseDiagnosisScores(selection: readonly CaseDiagnosisSelection[] | 'scored',
  candidates?: readonly CaseDiagnosisResult[]): readonly CaseDiagnosisSelection[] {
  if (selection !== 'scored') return selection;
  return (candidates ?? []).flatMap(result => result.score === null ? [] : [{
    id: result.id, evaluator: { key: result.evaluator }, displayScore: result.humanScore ?? result.score,
  }]).slice(0, 30);
}

export interface CaseDiagnosisPreview {
  capability: { available: boolean; missingEvidence: readonly string[]; code?: string };
  inputHash: string;
  snapshot: {
    experimentName?: string;
    trigger?: { description: string };
    skill?: { name: string; version: number; digest: string };
    input: string;
    actualOutput: string;
    referenceOutput: string | null;
    traceId?: string;
    executionSpanId?: string;
    traceRevision?: string;
    interactionCount: number;
    results: CaseDiagnosisResult[];
    artifacts?: { id: string; name: string; digest: string; evaluationId?: string; mediaType?: string; sizeBytes?: number }[];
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

  const preview = (projectId: string, id: string, caseId: string, resultIds: string[], signal?: AbortSignal) =>
    call<CaseDiagnosisPreview>(base(projectId, id, caseId), signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resultIds, preview: true }),
    });

  const start = (projectId: string, id: string, caseId: string, resultIds: string[], expectedInputHash: string, key: string, signal?: AbortSignal) =>
    call<{ id: string; state: CaseDiagnosisRun['state'] }>(base(projectId, id, caseId), signal, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ resultIds, expectedInputHash, background: true }),
    });

  return {
    list(projectId: string, id: string, caseId: string, signal?: AbortSignal) {
      return call<{ runs: CaseDiagnosisRun[]; candidates: CaseDiagnosisResult[] }>(base(projectId, id, caseId), signal);
    },
    preview,
    start,
    async rerun(projectId: string, snapshot: {
      experimentId: string; caseId: string; inputHash: string; results: readonly { id: string }[];
    }, key: string, signal?: AbortSignal) {
      const { experimentId, caseId, inputHash } = snapshot;
      const resultIds = snapshot.results.map(result => result.id);
      const current = await preview(projectId, experimentId, caseId, resultIds, signal);
      if (current.inputHash !== inputHash) {
        throw createUiError('web.errors.caseDiagnosis.inputChanged', 'WEB_CASE_DIAGNOSIS_INPUT_CHANGED');
      }
      const response = await start(projectId, experimentId, caseId, resultIds, inputHash, key, signal);
      if (typeof response.id !== 'string' || !response.id) {
        throw createUiError('web.errors.caseDiagnosis.apiResponseError', 'WEB_API_RESPONSE_ERROR');
      }
      return response;
    },
  };
}
