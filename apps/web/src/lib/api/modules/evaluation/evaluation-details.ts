import { createUiError } from '../../../../i18n/client-message';
import { createEvaluationClient } from './evaluation';
import type { ExperimentCaseRow } from './experiment-management';
import { requestJson } from '../../shared/json-request';

// The items view includes the published revisions but may abbreviate trajectory fields.
export async function readExperimentDatasetVersion(projectId: string, id: string, revision?: string,
  signal?: AbortSignal, transport?: typeof fetch) {
  const api = createEvaluationClient(transport);
  const items = await api.items(projectId, id, revision, signal);
  const mismatch = () => createUiError('web.errors.evaluationDetails.caseDatasetMismatch', 'WEB_CASE_DATASET_MISMATCH');
  if (items.id !== id || (revision && items.revision !== revision)) throw mismatch();
  const needsFullVersion = items.itemsView && items.cases.some(row => row.trajectory ||
    Object.keys(row.values).some(key => ['trajectory', 'trace'].includes(key.toLowerCase())));
  if (!needsFullVersion) return items;
  const full = await api.get(projectId, id, items.revision, signal);
  if (full.id !== id || full.revision !== items.revision || full.digest !== items.digest) throw mismatch();
  return { ...full, revisions: items.revisions };
}

export async function readExperimentDatasetCase(projectId: string, asset: { id: string; revision: string; digest: string },
  caseId: string, signal?: AbortSignal, transport?: typeof fetch) {
  const dataset = await createEvaluationClient(transport).get(projectId, asset.id, asset.revision, signal);
  if (!dataset || dataset.id !== asset.id || dataset.revision !== asset.revision || dataset.digest !== asset.digest) {
    throw createUiError("web.errors.evaluationDetails.caseDatasetMismatch", "WEB_CASE_DATASET_MISMATCH");
  }
  return dataset.cases.find(entry => entry.id === caseId);
}

export async function readExperimentCase(
  projectId: string,
  experimentId: string,
  caseId: string,
  signal?: AbortSignal,
  transport?: typeof fetch,
  managedCase?: Promise<Pick<ExperimentCaseRow, 'id' | 'state'> | undefined>,
) {
  const api = createEvaluationClient(transport);
  const report = await api.getExperimentReport(projectId, experimentId, signal);
  const { experiment, job, results } = report;
  const { plan } = experiment;
  const comparison = plan.mode === 'score_only' ? plan.comparisonPairs : undefined;
  const asset = comparison ? undefined : plan.dataset;
  const selectedTrace = plan.mode === 'score_only' ? plan.evidence.find(entry => entry.caseId === caseId) : undefined;
  const item = asset ? await readExperimentDatasetCase(projectId, asset, caseId, signal, transport)
    : selectedTrace && { id: caseId, input: comparison?.find(pair => pair.id === selectedTrace.comparisonCaseId)?.input ?? '',
      expectedOutput: selectedTrace.referenceOutput ?? '' };
  const caseBeforeTrace = plan.mode === 'score_only' && !selectedTrace ? await managedCase : undefined;
  if (!item || (plan.mode === 'score_only' && !selectedTrace && (caseBeforeTrace?.id !== caseId || caseBeforeTrace.state !== 'failed'))) {
    throw createUiError("web.errors.evaluationDetails.experimentCaseNotFound", "WEB_EXPERIMENT_CASE_NOT_FOUND");
  }
  return { experiment, job, item, selectedTrace, results: results.filter(result => result.caseId === caseId) };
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
