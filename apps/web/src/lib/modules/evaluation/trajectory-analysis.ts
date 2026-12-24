import type { Translate } from '../../../i18n/messages';
import type { DatasetSummary } from '../../api/modules/evaluation/evaluation';
import type { TrajectoryDatasetRef, TrajectoryResult, TrajectoryRun } from '../../api/modules/evaluation/trajectory-evaluation';

export function trajectoryFailure(t: Translate, row: TrajectoryResult) {
  const details = row.diagnostic;
  const code = details?.errorCode ?? 'EVALUATION_TRAJECTORY_CASE_FAILED';
  const key = 'evaluation.trajectoryEvaluation.diagnostics.' + code;
  const label = t(key);
  const message = label !== key ? label : details?.userMessage ?? row.errorMessage ?? '';
  if (!message) return '';
  return details?.errorId && details.requestId ? t('web.errors.request.details', {
    message, code, errorId: details.errorId, requestId: details.requestId,
  }) : message + ' · ' + code;
}

export const caseAnalysisDefaults = ['preset-agent-task-completion', 'preset-agent-trace-quality'] as const;
export const trajectoryReferenceLimit = 10;
export type TrajectoryReference = TrajectoryDatasetRef & Pick<DatasetSummary, 'name' | 'caseCount'>;
export type TrajectoryCaseConfig = { references: TrajectoryReference[]; evaluatorIds: string[] };

export function readTrajectoryCaseConfig(raw: string | null): TrajectoryCaseConfig {
  const defaults = { references: [], evaluatorIds: [...caseAnalysisDefaults] };
  if (!raw) return defaults;
  try {
    const data = JSON.parse(raw) as Partial<TrajectoryCaseConfig> | null;
    const references = new Map<string, TrajectoryReference>();
    if (Array.isArray(data?.references)) {
      for (const item of data.references.slice(0, trajectoryReferenceLimit)) {
        if (item && typeof item.id === 'string' && item.id && typeof item.revision === 'string' && item.revision &&
          typeof item.digest === 'string' && item.digest && typeof item.name === 'string' &&
          Number.isSafeInteger(item.caseCount) && item.caseCount >= 0) {
          references.set(item.id, { id: item.id, revision: item.revision, digest: item.digest, name: item.name, caseCount: item.caseCount });
        }
      }
    }
    const evaluatorIds = Array.isArray(data?.evaluatorIds)
      ? [...new Set(data.evaluatorIds.filter(id => typeof id === 'string' && id.length > 0))] : [];
    return { references: [...references.values()], evaluatorIds: evaluatorIds.length > 0 ? evaluatorIds : defaults.evaluatorIds };
  } catch {
    return defaults;
  }
}


export type TrajectoryExecutionReference = Pick<TrajectoryResult, 'executionId' | 'taskId' | 'traceId'>;

export function indexedTrajectoryExecution({ executionId, taskId, traceId }: TrajectoryExecutionReference) {
  const indexed = /^([0-9a-f]{32})(?::([0-9a-f]{16}))?$/.exec(executionId ?? taskId ?? traceId ?? '');
  return indexed ? { executionId: indexed[0], traceId: indexed[1], spanId: indexed[2] } : undefined;
}

export function trajectoryEvaluatorTraces(raw: TrajectoryResult['rawAnalysis']) {
  const result = raw?.resultEvaluation;
  const resultId = result && typeof result === 'object' && 'evaluatorSessionId' in result ? result.evaluatorSessionId : undefined;
  const trajectoryId = raw?.evaluatorSessionId;
  return [
    { kind: 'trajectory', id: trajectoryId },
    { kind: 'result', id: resultId },
  ].flatMap(({ kind, id }) => typeof id === 'string' && id.trim() ? [{ kind, id: id.trim() }] : []);
}

function wholeScore(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? Math.round(value * 100) : undefined;
}

type ScoredTrajectory = Pick<TrajectoryResult, 'status' | 'resultEvaluationScore' | 'trajectoryScore'>;

export function isPartialTrajectoryResult(row: ScoredTrajectory) {
  return row.status === 'done' &&
    (wholeScore(row.resultEvaluationScore) === undefined) !== (wholeScore(row.trajectoryScore) === undefined);
}

export function summarizeTrajectoryAnalysis(rows: readonly ScoredTrajectory[]) {
  let resultTotal = 0;
  let trajectoryTotal = 0;
  let scored = 0;
  let passed = 0;
  for (const row of rows) {
    if (row.status !== 'done') continue;
    const result = wholeScore(row.resultEvaluationScore);
    const trajectory = wholeScore(row.trajectoryScore);
    if (result === undefined || trajectory === undefined) continue;
    resultTotal += result;
    trajectoryTotal += trajectory;
    scored++;
    if ((result + trajectory) / 2 >= 60) passed++;
  }
  const resultAverage = scored ? Math.round(resultTotal / scored) : null;
  const trajectoryAverage = scored ? Math.round(trajectoryTotal / scored) : null;
  const overall = resultAverage === null || trajectoryAverage === null ? null : Math.round((resultAverage + trajectoryAverage) / 2);
  return { resultAverage, trajectoryAverage, overall, scored, passed,
    passRate: scored ? Math.round(passed * 100 / scored) : null };
}

export function summarizeTrajectoryExecution(rows: readonly ScoredTrajectory[],
  run: Pick<TrajectoryRun, 'traceCount' | 'runningCount' | 'failedCount'>, bothScoresExpected: boolean) {
  const { scored, overall } = summarizeTrajectoryAnalysis(rows);
  let running = 0;
  let failed = 0;
  let partial = 0;
  for (const row of rows) {
    if (row.status === 'pending' || row.status === 'running') running++;
    if (row.status === 'failed') failed++;
    if (bothScoresExpected && isPartialTrajectoryResult(row)) partial++;
  }
  if (rows.length < run.traceCount) {
    running = Math.max(running, run.runningCount);
    failed = Math.max(failed, run.failedCount);
  }
  return { total: Math.max(rows.length, run.traceCount), scored, overall, running, failed, partial };
}
