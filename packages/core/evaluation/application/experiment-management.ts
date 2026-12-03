import { createHash } from 'node:crypto';
import type { ObservationService } from '../../observation/trace-service';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { DatasetService } from '../dataset-service';
import type { ExperimentManagementReader } from '../experiment-management-service';
import type { ExperimentRetryService } from '../experiment-retry-service';
import type { ExperimentWatchService } from '../experiment-watch-service';
import type { CaseResult, ExperimentService, FrozenExperimentPlan } from '../experiment-service';
import { experimentError } from '../experiment-input';

export function managedExperimentResultId(id: string, row: Pick<CaseResult, 'caseId' | 'evaluator'>) {
  return createHash('sha256').update(JSON.stringify([id, row.caseId, row.evaluator.key, row.evaluator.version])).digest('hex');
}

export function createExperimentManagementReader({
  experiments, datasets, readTrace, retries, readPlan, watch,
}: {
  experiments: Pick<ExperimentService, 'report'>;
  datasets: Pick<DatasetService, 'get'>;
  readTrace?: ObservationService['getTraceDetail'];
  retries?: Pick<ExperimentRetryService, 'recent'>;
  watch?: Pick<ExperimentWatchService, 'isEnabled'>;
  readPlan?(context: Parameters<ExperimentService['report']>[0], id: string): Promise<FrozenExperimentPlan>;
}): ExperimentManagementReader {
  return {
    async readCases(context, id, caseId, page) {
      const retryStates = await retries?.recent(context, id);
      const { experiment, job, results } = await experiments.report(context, id);
      const { plan } = experiment;
      const pinned = await readPlan?.(context, id);
      const frozenCases = pinned && new Map(pinned.cases.map(item => [item.id, item]));
      const asset = plan.mode === 'score_only' && plan.comparison ? undefined : plan.dataset;
      const version = asset && await datasets.get(context, asset.id, asset.revision);
      if (asset && version?.digest !== asset.digest) {
        throw experimentError('EXPERIMENT_DATASET_CHANGED', 'conflict', '评测集摘要与指定版本不一致。');
      }
      const selection = plan.mode === 'score_only' ? new Map(plan.evidence.map(row => [row.caseId, row])) : undefined;
      const sourceCases = version?.cases ?? pinned?.cases.map(item => ({
        id: item.id, input: item.input, expectedOutput: item.reference,
      })) ?? [];
      const inScope = sourceCases.filter(row => (!frozenCases || frozenCases.has(row.id)) &&
        (!selection || selection.has(row.id)) && (!caseId || row.id === caseId));
      if (caseId && !inScope.length) throw experimentError('EXPERIMENT_CASE_NOT_FOUND', 'not-found', '未找到该实验的用例。');
      const offset = page?.cursor ? inScope.findIndex(row => row.id === page.cursor) + 1 : 0;
      if (page?.cursor && offset === 0) throw experimentError('EXPERIMENT_CASE_CURSOR_INVALID', 'invalid-input', '无效的实验用例分页游标。');
      const pageRows = page ? inScope.slice(offset, offset + page.limit) : inScope;
      const cases = await Promise.all(pageRows.map(async row => {
        const statuses = results.filter(result => result.caseId === row.id);
        const retry = retryStates?.get(row.id);
        const state = retry?.state === 'queued' || retry?.state === 'running' ? retry.state :
          statuses.length ? 'completed' : job?.state ?? 'queued';
        const selected = selection?.get(row.id);
        const traceId = statuses.find(result => result.traceId)?.traceId ?? selected?.traceId;
        const frozen = frozenCases?.get(row.id);
        let actualOutput = frozen?.output == null ? undefined : typeof frozen.output === 'string' ? frozen.output : JSON.stringify(frozen.output);
        let traceRevision = selected?.revision;
        if (actualOutput === undefined && caseId && traceId && readTrace && state === 'completed') {
          const trace = await readTrace(context, traceId).catch(error => {
            if (!(error instanceof ApplicationError && error.definition.category === 'not-found')) throw error;
            return undefined;
          });
          if (trace && (!selected || selected.revision === trace.revision)) {
            traceRevision = trace.revision;
            const span = selected ? trace.spans.find(item => item.spanId === selected.spanId) :
              [...trace.spans].reverse().find(item => item.attributes.output !== undefined ||
                item.attributes['output.value'] !== undefined || item.attributes.role === 'assistant');
            const output = span?.attributes.output ?? span?.attributes['output.value'] ?? span?.attributes.content;
            actualOutput = output == null ? undefined : typeof output === 'string' ? output : JSON.stringify(output);
          }
        }
        return { id: row.id, input: row.input, expectedOutput: frozen?.reference ?? row.expectedOutput, actualOutput, traceId, traceRevision, state,
          ...(selected?.comparisonSide && { comparisonSide: selected.comparisonSide, comparisonCaseId: selected.comparisonCaseId }),
          ...(retry && { retry }) };
      }));
      const ids = new Set(cases.map(row => row.id));
      const target = results.filter(row => ids.has(row.caseId)).map(row => ({
        ...row,
        id: managedExperimentResultId(id, row),
      }));
      const managed = target.map(row => ({ ...row, humanScore: null, humanReason: null, humanBy: null, humanAt: null }));
      const watchMode = plan.mode === 'score_only' && plan.watch !== undefined && await watch?.isEnabled(context, id) === true;
      return { id, name: experiment.name, watchMode, cases, results: managed,
        ...(offset + pageRows.length < inScope.length && { nextCursor: pageRows.at(-1)?.id }) };
    },
  };
}
