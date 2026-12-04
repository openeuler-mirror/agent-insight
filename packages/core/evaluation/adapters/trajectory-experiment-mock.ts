import { selectExperimentCasePage } from '../application/experiment-case-page';
import { createHash } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import { trajectoryError } from '../validation/trajectory-evaluation-input';
import type { DatasetVersion } from '../interfaces/dataset-service';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import type { CaseResult, ExperimentReport, ExperimentState } from '../interfaces/experiment-service';
import type { TrajectoryExperimentResult, TrajectoryExperimentService } from '../interfaces/trajectory-experiment-service';
import type { TrajectoryResult, TrajectoryRun } from '../interfaces/trajectory-evaluation-service';
import { createTrajectoryEvaluationSimulator, type TrajectoryEvaluationMockOptions } from './trajectory-evaluation-mock';

const prefix = 'mock-trajectory-experiment-';
export const isTrajectoryExperimentMockId = (id: string) => id.startsWith(prefix);

function experimentCase(row: TrajectoryResult): TrajectoryExperimentResult {
  return { ...row, caseId: row.id };
}

function caseState(status: TrajectoryResult['status']): Exclude<ExperimentState, 'draft'> {
  if (status === 'pending') return 'queued';
  if (status === 'done') return 'completed';
  return status;
}

function scores(run: TrajectoryRun, row: TrajectoryResult): CaseResult[] {
  return row.status === 'done' ? run.evaluatorIds.map(key => {
    const score = key === 'preset-agent-trace-quality' ? row.trajectoryScore
      : key === 'preset-agent-task-completion' ? row.resultEvaluationScore
        : row.customEvaluationScore;
    const evaluator = { key, version: '1.0.0' };
    return score == null ? { caseId: row.id, evaluator, status: 'unscored', reason: 'MOCK_SCORE_UNAVAILABLE' }
      : { caseId: row.id, evaluator, status: 'scored', score, minimum: 0, maximum: 1, traceId: row.traceId ?? undefined };
  }) : [];
}

function datasetRef(dataset: DatasetVersion): EvaluationAsset {
  return { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
}

export interface TrajectoryExperimentMock extends TrajectoryExperimentService {
  readDataset(context: CallContext, id: string, revision?: string): Promise<DatasetVersion>;
}

export function createTrajectoryExperimentMock(options: TrajectoryEvaluationMockOptions = {}): TrajectoryExperimentMock {
  const simulator = createTrajectoryEvaluationSimulator({ ...options, runIdPrefix: prefix, evidence(context, target) {
    return options.evidence?.(context, target) ?? (target.taskId === 'mock-trajectory-fail' ? { failure: {
      errorCode: 'MOCK_TRAJECTORY_INPUT_UNAVAILABLE', userMessage: 'Mock trajectory input unavailable', retryable: true,
    } } : undefined);
  } });
  const snapshots = new Map<string, DatasetVersion>();
  const snapshotKey = (context: CallContext, id: string, revision: string) => JSON.stringify([context.projectId, context.principalId, id, revision]);

  function dataset(context: CallContext, run: TrajectoryRun, rows: readonly TrajectoryResult[]): DatasetVersion {
    const cases = rows.map(row => ({
      id: row.id, input: row.traceInput ?? row.taskId ?? '', expectedOutput: '',
      evaluationFocus: '', tags: [], trajectory: '', values: {},
    }));
    const hash = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
    const revision = hash.slice(0, 16);
    const version: DatasetVersion = {
      id: run.runId, revision, digest: 'sha256:' + hash, name: run.taskTitle, description: run.taskDescription ?? '',
      targetAgent: '', targetSkill: run.skillName ?? '', tags: [], datasetKind: 'trajectory', fields: [], cases,
      caseCount: cases.length, createdAt: run.createdAt, updatedAt: run.createdAt,
    };
    snapshots.set(snapshotKey(context, run.runId, revision), version);
    return version;
  }

  async function report(context: CallContext, id: string): Promise<ExperimentReport> {
    const { run, results } = await simulator.readRun(context, id);
    const version = dataset(context, run, results);
    const state: ExperimentState = !results.length ? 'draft' : results.some(row => row.status === 'running') ? 'running'
      : results.some(row => row.status === 'pending') ? 'queued'
      : results.some(row => row.status === 'failed') ? 'failed'
      : results.some(row => row.status === 'cancelled') ? 'cancelled' : 'completed';
    return {
      experiment: { id, name: run.taskTitle, createdAt: run.createdAt, state, plan: {
        mode: 'score_only', dataset: datasetRef(version), evaluators: run.evaluatorIds.map(key => ({ key, version: '1.0.0' })),
        evidence: results.map(row => ({ caseId: row.id, traceId: row.traceId ?? row.taskId ?? row.id,
          revision: '1', spanId: 'mock-trajectory-root' })),
      } },
      job: state === 'draft' ? undefined : { id, state, completedCases: run.doneCount, totalCases: run.traceCount },
      results: results.flatMap(row => scores(run, row)),
    };
  }

  return {
    listRuns: simulator.listRuns,
    stopOwnedRuns: simulator.stopOwnedRuns,
    async listResults(context, query) {
      const { results } = await simulator.listResults(context, query);
      return { results: results.map(experimentCase) };
    },
    async submit(context, { experimentId, ...input }, key) {
      const result = await simulator.submit(context, { ...input, evaluatorRunId: experimentId }, key);
      return { success: true, experimentId: result.evaluatorRunId };
    },
    report,
    async readDataset(context, id, revision) {
      const { run, results } = await simulator.readRun(context, id);
      const current = dataset(context, run, results);
      const version = revision === undefined ? current : snapshots.get(snapshotKey(context, id, revision));
      if (!version) throw trajectoryError('TRAJECTORY_DATASET_NOT_FOUND', 'not-found', '未找到该模拟评测集版本。');
      return structuredClone(version);
    },
    async readCases(context, id, caseId, page) {
      const { run, results } = await simulator.readRun(context, id);
      const matching = caseId ? results.filter(row => row.id === caseId) : results;
      if (caseId && !matching.length) {
        throw trajectoryError('TRAJECTORY_RESULT_NOT_FOUND', 'not-found', '未找到该轨迹评分结果。');
      }
      const { rows, pagination } = selectExperimentCasePage(matching, caseId ? undefined : page);
      return { id, name: run.taskTitle, watchMode: false, ...pagination,
        cases: rows.map(row => ({ id: row.id, input: row.traceInput ?? '', actualOutput: row.traceOutput ?? undefined,
          traceId: row.traceId ?? undefined, state: caseState(row.status) })),
        results: rows.flatMap(row => scores(run, row).map(score => ({ ...score, id: row.id + '-' + score.evaluator.key,
          humanScore: null, humanReason: null, humanBy: null, humanAt: null }))),
      };
    },
    async cancel(context, id) {
      await simulator.cancelRun(context, id);
      return report(context, id);
    },
    retryCase: simulator.retryCase,
    async deleteCase(context, id, caseId) {
      await simulator.readRun(context, id);
      const { deleted } = await simulator.deleteResult(context, { runId: id, resultId: caseId });
      if (!deleted) throw trajectoryError('TRAJECTORY_RESULT_NOT_FOUND', 'not-found', '未找到该轨迹评分结果。');
      return { deleted: true, experimentDeleted: false };
    },
    async deleteRun(context, id) {
      await simulator.readRun(context, id);
      await simulator.deleteRun(context, id);
      for (const key of snapshots.keys()) {
        const [projectId, principalId, runId] = JSON.parse(key);
        if (projectId === context.projectId && principalId === context.principalId && runId === id) snapshots.delete(key);
      }
      return { deleted: true, cancellationPending: false };
    },
  };
}
