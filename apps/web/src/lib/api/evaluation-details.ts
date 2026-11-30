import { createUiError } from '../../i18n/client-message';
import { createEvaluationClient } from './evaluation';
import { requestJson } from './json-request';

export async function readExperimentCase(
  projectId: string,
  experimentId: string,
  caseId: string,
  signal?: AbortSignal,
  transport?: typeof fetch,
) {
  const api = createEvaluationClient(transport);
  const report = await api.getExperimentReport(projectId, experimentId, signal);
  const { experiment, results } = report;
  const { plan } = experiment;
  const dataset = await api.get(projectId, plan.dataset.id, plan.dataset.revision, signal);
  if (dataset.id !== plan.dataset.id || dataset.revision !== plan.dataset.revision || dataset.digest !== plan.dataset.digest) {
    throw createUiError("web.errors.evaluationDetails.caseDatasetMismatch", "WEB_CASE_DATASET_MISMATCH");
  }
  const item = dataset.cases.find(entry => entry.id === caseId);
  const selectedTrace = plan.mode === 'score_only' ? plan.evidence.find(entry => entry.caseId === caseId) : undefined;
  if (!item || (plan.mode === 'score_only' && !selectedTrace)) {
    throw createUiError("web.errors.evaluationDetails.experimentCaseNotFound", "WEB_EXPERIMENT_CASE_NOT_FOUND");
  }
  return { experiment, item, selectedTrace, results: results.filter(result => result.caseId === caseId) };
}

export async function readEvaluationVersion(
  projectId: string, id: string, signal?: AbortSignal, transport: typeof fetch = fetch,
) {
  const body = await requestJson(transport,
    `/v1/projects/${encodeURIComponent(projectId)}/evaluation/evaluations/${encodeURIComponent(id)}`, signal) as
    { evaluation?: { skillName: string | null; version: number } } | undefined;
  const evaluation = body?.evaluation;
  if (!evaluation || (typeof evaluation.skillName !== 'string' && evaluation.skillName !== null) ||
      !Number.isSafeInteger(evaluation.version) || evaluation.version < 1) {
    throw createUiError("web.errors.evaluationDetails.apiResponseError", "WEB_API_RESPONSE_ERROR");
  }
  return evaluation;
}
