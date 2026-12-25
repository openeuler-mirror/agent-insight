import { createUiError } from '../../../../i18n/client-message';
import { prepareComparisonRun } from '../../../modules/evaluation/experiment-comparison';
import { createBenchmarkClient } from './benchmark';
import { createEvaluationClient, type DatasetVersion, type Experiment, type ExperimentResult } from './evaluation';
import { createExperimentManagementApi, type ExperimentCaseRow } from './experiment-management';

function incomplete(): never {
  throw createUiError('evaluation.compare.incomplete', 'WEB_COMPARISON_INCOMPLETE');
}

export function createComparisonReader(project: string, signal: AbortSignal, transport: typeof fetch = fetch) {
  const api = createEvaluationClient(transport);
  const benchmark = createBenchmarkClient(transport);
  const management = createExperimentManagementApi(transport);
  const assets = new Map<string, Promise<DatasetVersion>>();
  let catalog: ReturnType<typeof api.listEvaluators> | undefined;

  function dataset({ plan }: Experiment) {
    if (plan.mode === 'score_only') return;
    const { id, revision, digest } = plan.dataset;
    const key = JSON.stringify([id, revision, digest]);
    if (!assets.has(key)) {
      assets.set(key, api.get(project, id, revision, signal).then(data => {
        if (data.id !== id || data.revision !== revision || data.digest !== digest) incomplete();
        return data;
      }));
    }
    return assets.get(key);
  }

  async function ordinary(id: string) {
    const cases: ExperimentCaseRow[] = [];
    const results: ExperimentResult[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      signal.throwIfAborted();
      const batch = await management.listCases(project, id, { cursor, limit: 100 }, signal);
      cases.push(...batch.cases);
      results.push(...batch.results.filter(item => !item.provisional));
      cursor = batch.nextCursor;
      if (!cursor && batch.caseTotal !== undefined && batch.caseTotal !== cases.length) incomplete();
      if (cursor && cursors.has(cursor)) incomplete();
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return { cases, results };
  }

  async function official(id: string, evaluatorKey: string, revision?: Promise<DatasetVersion>) {
    const cases: ExperimentCaseRow[] = [];
    let page = 1;
    const [{ results }, asset] = await Promise.all([api.getExperimentReport(project, id, signal), revision]);
    const questions = new Map(asset?.cases.map(item => [item.id, item.input]));
    const summaries = new Map<string, string>();
    while (true) {
      signal.throwIfAborted();
      const batch = await benchmark.report(project, id, { page, pageSize: 100 }, signal);
      for (const item of batch.cases) {
        if (item.summary) summaries.set(item.caseId, item.summary);
        cases.push({
          id: item.caseId, datasetCaseId: item.reliability ? JSON.stringify([item.datasetCaseId ?? item.externalCaseId,
            item.reliability.condition, item.reliability.class, item.reliability.repeat]) : item.datasetCaseId ?? item.externalCaseId ?? item.caseId,
          input: item.instruction || questions.get(item.datasetCaseId ?? item.caseId) || item.externalCaseId || item.caseId,
          state: item.runStatus === 'evaluated' ? 'completed' : 'failed', traceId: item.execution.traceId ?? undefined,
        });
      }
      if (cases.length === batch.pagination.total) break;
      if (!batch.cases.length || cases.length > batch.pagination.total) incomplete();
      page++;
    }
    return {
      cases,
      results: results.map(result => {
        const summary = summaries.get(result.caseId);
        return summary && result.evaluator.key === evaluatorKey
          ? { ...result, evidence: { summary, ...result.evidence } } : result;
      }),
    };
  }

  return {
    async load(experiment: Experiment) {
      const { id, plan } = experiment;
      const revision = dataset(experiment);
      const [data, asset, descriptors] = await Promise.all([
        plan.mode === 'benchmark' ? official(id, plan.evaluatorKey, revision) : ordinary(id), revision,
        catalog ??= api.listEvaluators(project, signal, true, true),
      ]);
      return prepareComparisonRun(experiment, data.cases, data.results, asset, descriptors.items);
    },
  };
}
