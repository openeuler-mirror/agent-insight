import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { DatasetVersion } from '../dataset-service';
import type { TrajectoryJudgementInput } from './trajectory-judge';
import type { PinnedTrajectoryEvaluator } from './trajectory-custom-evaluators';
import type { TrajectoryResult, TrajectoryResultQuery, TrajectoryRun, TrajectoryRunQuery } from '../trajectory-evaluation-service';

export type TrajectoryKind = 'standalone' | 'experiment';

export type StoredTrajectoryRun = Omit<TrajectoryRun, 'traceCount' | 'doneCount' | 'runningCount' | 'failedCount' | 'avgScore'> & {
  watchEnabledAt?: string;
  customEvaluators?: readonly PinnedTrajectoryEvaluator[];
};

export interface TrajectoryEntry {
  row: TrajectoryResult;
  evidence?: TrajectoryJudgementInput;
  revision?: string;
  spanId?: string;
  artifact?: import('../../../foundation/common/shared-interfaces/artifact-ref').ArtifactRef;
  frozenSkills?: readonly import('../evaluation-service').EvaluatedSkill[];
  referencePoints?: readonly string[];
}

export interface ClaimedTrajectory extends TrajectoryEntry {
  previous?: TrajectoryResult;
  owner: string;
  kind: TrajectoryKind;
  token: string;
  definition: StoredTrajectoryRun;
}

export interface TrajectoryRecords {
  operation(context: WorkspaceContext, kind: TrajectoryKind, key: string, digest: string): Promise<string | undefined>;
  submit(context: WorkspaceContext, kind: TrajectoryKind, run: StoredTrajectoryRun, entries: readonly TrajectoryEntry[],
    key: string, digest: string, append: boolean): Promise<string>;
  listRuns(context: WorkspaceContext, kind: TrajectoryKind, query: TrajectoryRunQuery):
    Promise<{ metadata: readonly StoredTrajectoryRun[]; hasMore: boolean }>;
  run(context: WorkspaceContext, kind: TrajectoryKind, id: string): Promise<StoredTrajectoryRun | undefined>;
  entries(context: WorkspaceContext, kind: TrajectoryKind, query: TrajectoryResultQuery, id?: string): Promise<TrajectoryEntry[]>;
  readDataset(context: WorkspaceContext, kind: TrajectoryKind, id: string, revision: string): Promise<DatasetVersion | undefined>;
  cancel(context: WorkspaceContext, kind: TrajectoryKind, id?: string): Promise<{ cancelledEvalRows: number; abortedEvalRuns: number }>;
  deleteRun(context: WorkspaceContext, kind: TrajectoryKind, id: string, allowActive: boolean): Promise<number>;
  deleteEntries(context: WorkspaceContext, kind: TrajectoryKind, selector: { runId?: string; taskId?: string; resultId?: string }): Promise<number>;
  retry(context: WorkspaceContext, kind: TrajectoryKind, id: string, resultId: string, key: string, digest: string): Promise<string>;
  watch(context: WorkspaceContext, id: string, watchedAgent: string, autoWatch: boolean): Promise<void>;
  watchers(context: WorkspaceContext, offset: number): Promise<readonly { owner: string; run: StoredTrajectoryRun }[]>;
  appendWatched(context: WorkspaceContext, runId: string, entry: TrajectoryEntry): Promise<boolean>;
  claim(context: WorkspaceContext, leaseMs: number): Promise<ClaimedTrajectory | undefined>;
  pinSkills(context: WorkspaceContext, claim: ClaimedTrajectory, skills: NonNullable<TrajectoryEntry['frozenSkills']>): Promise<boolean>;
  renew(context: WorkspaceContext, claim: ClaimedTrajectory, leaseMs: number): Promise<boolean>;
  finish(context: WorkspaceContext, claim: ClaimedTrajectory, row: TrajectoryResult): Promise<boolean>;
}
