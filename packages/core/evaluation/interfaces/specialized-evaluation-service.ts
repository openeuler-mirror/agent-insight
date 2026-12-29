import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { OwnedEvaluationStopService } from './trajectory-evaluation-service';

export interface StaticEvaluationRecord {
  readonly evaluationId: string;
  readonly ranAt: string;
  readonly status: 'completed' | 'failed';
  readonly issuesCount: number;
  readonly severityHistogram: { readonly high: number; readonly medium: number; readonly low: number };
  readonly generator: string;
  readonly l2Scores: {
    readonly scores: Readonly<Record<string, number>>;
    readonly comments?: Readonly<Record<string, string>>;
    readonly maximum?: 5 | 100;
  };
}

export interface TriggerCaseDraft {
  readonly id?: string;
  readonly query: string;
  readonly shouldTrigger: boolean;
  readonly rationale?: string;
  readonly source?: 'llm-draft' | 'user-added' | 'user-edited' | 'trace-mined';
}

export interface TriggerSet {
  readonly id: string;
  readonly version: number;
  readonly createdAt: string;
  readonly description: string;
  readonly status: 'drafting' | 'ready';
  readonly versionSource: 'manual' | 'user-upload' | 'llm-draft';
  readonly versionNote?: string;
  readonly itemCount: number;
  readonly items: readonly (TriggerCaseDraft & { readonly id: string })[];
}

export interface TriggerSetDraft {
  readonly versionId?: string;
  readonly description?: string;
  readonly items: readonly TriggerCaseDraft[];
}

export interface TriggerRunCommand {
  readonly skillVersion: number;
  readonly triggerSetId: string;
  readonly runsPerQuery: number;
  readonly triggerThreshold: number;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
  readonly modelConfigId?: string;
}

export interface TriggerEvaluationRun {
  readonly id: string;
  readonly createdAt: string;
  readonly status: 'running' | 'done' | 'cancelled' | 'failed';
  readonly error?: ApiError;
  readonly errorMessage?: string;
  readonly skillVersion: number;
  readonly passRate: number | null;
  readonly truePositiveRate: number | null;
  readonly falsePositiveRate: number | null;
  readonly results: readonly {
    readonly itemId: string;
    readonly query: string;
    readonly shouldTrigger: boolean;
    readonly runsTriggered: number;
    readonly runsTotal: number;
    readonly pass: boolean;
  }[];
}

export interface SpecializedEvaluationService extends OwnedEvaluationStopService {
  readStatic(context: CallContext, name: string, version: number): Promise<{ readonly latest: StaticEvaluationRecord | null; readonly history: readonly StaticEvaluationRecord[] }>;
  runStatic(context: CallContext, name: string, version: number, operationKey: string): Promise<{ readonly evaluationId: string }>;
  readTriggerSets(context: CallContext, name: string, versionId?: string): Promise<{ readonly set: TriggerSet | null; readonly versions: readonly Omit<TriggerSet, 'items'>[] }>;
  saveTriggerSet(context: CallContext, name: string, draft: TriggerSetDraft, operationKey: string): Promise<TriggerSet>;
  uploadTriggerSet(context: CallContext, name: string, items: readonly TriggerCaseDraft[], note: string | undefined, operationKey: string): Promise<TriggerSet>;
  draftTriggerSet(context: CallContext, name: string, modelConfigId: string | undefined, operationKey: string, skillVersion?: number): Promise<TriggerSet>;
  deleteTriggerSets(context: CallContext, name: string): Promise<void>;
  listTriggerRuns(context: CallContext, name: string, version?: number, limit?: number): Promise<readonly TriggerEvaluationRun[]>;
  startTrigger(context: CallContext, name: string, command: TriggerRunCommand, operationKey: string): Promise<TriggerEvaluationRun>;
  cancelTrigger(context: CallContext, name: string, id: string): Promise<TriggerEvaluationRun>;
}
