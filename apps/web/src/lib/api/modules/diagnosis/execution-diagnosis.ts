import { createUiError } from '../../../../i18n/client-message';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { ApiError } from '../../../shared/errors/api-request';

export type DebugStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type Severity = 'low' | 'medium' | 'high';
interface DebugRun { id: string; status: DebugStatus; ranAt?: string; error?: ApiError }
export interface DebugProgressRef {
  traceStepIndex: number;
  spanId: string;
}

export interface DebugProgressEvent {
  seq: number;
  at: string;
  title: string;
  summary: string;
  state: string;
  module?: string;
  kind?: string;
  refs?: DebugProgressRef[];
}

export interface DebugProgress {
  runId: string;
  events: DebugProgressEvent[];
}
interface DebugSupplementalEvidence {
  summary: string;
  severity: Severity;
  facts: string[];
  mechanism: string;
  faultChain: string[];
  anchors: { traceStepIndex?: number; traceNodeLabel?: string; anchorId?: string; sourceInteractionIndex?: number; note?: string; spanId?: string }[];
  correctionGuidance: string;
  confidence?: number;
  details: Record<string, unknown>;
}
interface DebugFinding {
  id: string; severity: Severity; summary: string; evidence: string; correctionGuidance: string; confidence?: number;
  supplementalEvidence?: DebugSupplementalEvidence[];
}
export interface ExecutionDiagnosisReport {
  executionId: string;
  generatedAt: string;
  interactionHash: string;
  modelLabel?: string;
  skippedReason?: string;
  rootCause: { criticalModule: string; criticalErrorType: string; summary: string; evidence: string; correctionGuidance: string } | null;
  findings: DebugFinding[];
  detectorFindings?: DebugFinding[];
  issues: { id: string; module: string; step: number; errorType: string; severity: Severity; evidence: string; reasoning: string; spanId?: string }[];
  phase1Grid?: { step: number; module: string; errorDetected: boolean; errorType: string; evidence: string; reasoning: string; spanId?: string }[];
  stepRecords?: { step: number; title: string; inputContext: string; agentOutput: string; environmentResponse: string; spanId?: string }[];
  stats: { stepCount: number; candidateWindowCount: number; issueCount: number; llmCallCount: number; durationMs: number };
}

export interface SkillsCheck {
  status: DebugStatus;
  generatedAt?: string;
  reasonText?: string;
  keyActionResults: { actionId: string; actionContent: string; coverage: 'covered' | 'partial' | 'missing' | 'not_applicable'; severity: Severity;
    traceComparisonAnalysis: string; skillImprovementSuggestion: string }[];
  skillSuggestions: { category: string; severity: Severity; summary: string; evidence: string; improvementSuggestion: string }[];
}

interface TaskEnvelope { row: DebugRun | null; progress?: DebugProgress | null; cached?: boolean }
export interface DebugResult extends TaskEnvelope { report: ExecutionDiagnosisReport | null }
export interface SkillsResult extends TaskEnvelope { skillsAnalysis: SkillsCheck | null }

export function createExecutionDiagnosisApi(transport: typeof fetch = fetch) {
  const path = (projectId: string, executionId: string) =>
    `/v1/projects/${encodeURIComponent(projectId)}/diagnosis/executions/${encodeURIComponent(executionId)}/trace-diagnosis`;

  function read<T>(result: unknown): T {
    if (!result || typeof result !== 'object' || !('row' in result)) throw createUiError("web.errors.executionDiagnosis.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return result as T;
  }
  async function run<T>(url: string, force: boolean, key: string, signal?: AbortSignal) {
    const response = await requestResponse(transport, url, signal, {
      method: 'POST', body: JSON.stringify({ force }),
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
    });
    return read<T>(await response.json().catch(() => undefined));
  }

  return {
    async report(projectId: string, executionId: string, signal?: AbortSignal) {
      return read<DebugResult>(await requestJson(transport, path(projectId, executionId), signal));
    },
    run(projectId: string, executionId: string, force: boolean, key: string, signal?: AbortSignal) {
      return run<DebugResult>(path(projectId, executionId), force, key, signal);
    },
    async remove(projectId: string, executionId: string, signal?: AbortSignal) {
      await requestResponse(transport, path(projectId, executionId), signal, { method: 'DELETE' });
    },
    async skills(projectId: string, executionId: string, signal?: AbortSignal) {
      return read<SkillsResult>(await requestJson(transport, path(projectId, executionId) + '/skills-analysis', signal));
    },
    runSkills(projectId: string, executionId: string, force: boolean, key: string, signal?: AbortSignal) {
      return run<SkillsResult>(path(projectId, executionId) + '/skills-analysis', force, key, signal);
    },
    async importReport(projectId: string, executionId: string, generatedAt: string, signal?: AbortSignal) {
      const response = await requestResponse(transport, `/v1/projects/${encodeURIComponent(projectId)}/diagnosis/runs/from-trace`, signal, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ executionId, generatedAt }),
      });
      const result: { runId?: unknown } | undefined = await response.json().catch(() => undefined);
      if (typeof result?.runId !== 'string' || !result.runId) throw createUiError("web.errors.executionDiagnosis.apiResponseError.2", "WEB_API_RESPONSE_ERROR");
      return result.runId;
    },
  };
}
