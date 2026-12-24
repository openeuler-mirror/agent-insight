import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';

export type AnalysisMode = 'compare' | 'dynamic';

export type AnalysisMatch = { analyzed: false } | {
  analyzed: true;
  mode: AnalysisMode;
  usedSkillName?: string;
  usedSkillVersion?: number;
  interactionCount: number;
  currentInteractionCount?: number;
  hasUpdate?: boolean;
  matchedAt?: string;
  analysisText?: string;
  match?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  flowJson?: string;
  extractedSteps?: string;
  staticMermaid?: string;
  dynamicMermaid?: string;
};

function decode(value: unknown): AnalysisMatch {
  if (!value || typeof value !== 'object' || !('analyzed' in value) ||
    (value.analyzed !== false &&
      (value.analyzed !== true || !('mode' in value) || !['compare', 'dynamic'].includes(String(value.mode)) ||
       !('interactionCount' in value) || !Number.isInteger(value.interactionCount)))) {
    throw createUiError("web.errors.analysisMatch.apiResponseError", "WEB_API_RESPONSE_ERROR");
  }
  return value as AnalysisMatch;
}

export function createAnalysisMatchApi(transport: typeof fetch = fetch) {
  const path = (projectId: string, executionId: string) =>
    `/v1/projects/${encodeURIComponent(projectId)}/diagnosis/executions/${encodeURIComponent(executionId)}/analyze-match`;
  return {
    async read(projectId: string, executionId: string, signal?: AbortSignal) {
      return decode(await requestJson(transport, path(projectId, executionId), signal));
    },
    async run(projectId: string, executionId: string, mode: AnalysisMode, signal?: AbortSignal) {
      const response = await requestResponse(transport, path(projectId, executionId), signal, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
      });
      return decode(await response.json().catch(() => undefined));
    },
  };
}
