import { createHash } from 'node:crypto';
import type { DatasetVersion } from '../interfaces/dataset-service';
import type { StoredTrajectoryRun, TrajectoryEntry } from '../interfaces/internal/trajectory-records';

export function trajectoryDatasetVersion(run: StoredTrajectoryRun, entries: readonly TrajectoryEntry[]): DatasetVersion {
  const cases = entries.map(({ row, evidence }) => ({
    id: row.id, input: row.traceInput ?? row.taskId ?? row.executionId ?? '',
    expectedOutput: evidence?.expectedOutput ?? '', evaluationFocus: evidence?.evaluationFocus ?? '', tags: [],
    trajectory: evidence?.referenceTrajectory ?? '', values: {},
  }));
  const digest = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
  return { id: run.runId, revision: digest.slice(0, 32), digest: 'sha256:' + digest, name: run.taskTitle,
    description: run.taskDescription ?? '', targetAgent: run.watchedAgent ?? '', targetSkill: run.skillName ?? '',
    tags: [], datasetKind: 'trajectory', fields: [], cases, caseCount: cases.length,
    createdAt: run.createdAt, updatedAt: run.createdAt };
}
