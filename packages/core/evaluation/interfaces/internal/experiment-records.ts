import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { CaseResult, Experiment, ExperimentReport, FrozenExperimentPlan, OrdinaryCaseExecution } from '../experiment-service';

export interface ExperimentWrite {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly plan: FrozenExperimentPlan;
  readonly requestDigest: string;
  readonly key: string;
}

export interface ClaimedExperiment {
  readonly experiment: Experiment;
  readonly plan: FrozenExperimentPlan;
  readonly jobId: string;
  readonly ownerId: string;
  readonly savedCaseIds: readonly string[];
  readonly failedCaseIds: readonly string[];
  readonly caseProgress?: Readonly<Record<string, OrdinaryCaseExecution>>;
}

export interface ExperimentRecords {
  create(context: WorkspaceContext, input: ExperimentWrite): Promise<Experiment>;
  findCreate(context: WorkspaceContext, key: string): Promise<{ experiment: Experiment; requestDigest: string } | undefined>;
  list(context: WorkspaceContext, ids?: readonly string[]): Promise<Experiment[]>;
  report(context: WorkspaceContext, id: string, includeBaseline?: boolean): Promise<ExperimentReport | undefined>;
  rename(context: WorkspaceContext, id: string, name: string): Promise<Experiment | undefined>;
  inspectStart(context: WorkspaceContext, id: string, key: string): Promise<
    { kind: 'replay'; receipt: { id: string } } | { kind: 'queue' | 'register-key' }>;
  findCopy(context: WorkspaceContext, id: string, key: string, requestDigest: string): Promise<{ id: string; runId: string } | undefined>;
  start(context: WorkspaceContext, id: string, input: { runId: string; key: string }): Promise<{ id: string }>;
  copyAndStart(context: WorkspaceContext, id: string, input: { copyId: string; name: string; createdAt: string; runId: string; key: string; requestDigest: string }):
    Promise<{ id: string; runId: string }>;
  cancel(context: WorkspaceContext, id: string): Promise<ExperimentReport | undefined>;
  claim(context: WorkspaceContext, leaseToken: string, leaseMs: number, runtimes: readonly {
    key: string;
    version: string;
  }[]): Promise<ClaimedExperiment | undefined>;
  renew(context: WorkspaceContext, jobId: string, leaseToken: string, leaseMs: number): Promise<boolean>;
  recordCaseProgress(context: WorkspaceContext, jobId: string, leaseToken: string, caseId: string, progress: OrdinaryCaseExecution): Promise<boolean>;
  checkpointCase(context: WorkspaceContext, jobId: string, leaseToken: string, caseId: string, results: readonly CaseResult[],
    caseOrder: ReadonlyMap<string, number>): Promise<boolean>;
  finish(context: WorkspaceContext, jobId: string, leaseToken: string, result: {
    errorId?: string;
    errorCode?: string;
  }): Promise<boolean>;
}
