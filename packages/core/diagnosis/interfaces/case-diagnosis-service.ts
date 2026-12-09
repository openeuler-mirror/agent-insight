import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DiagnosisInput, DiagnosisRun } from './diagnosis-service';

export interface CaseDiagnosisTarget {
  experimentName?: string;
  input: string;
  actualOutput: string;
  referenceOutput: string | null;
  traceId?: string;
  traceRevision?: string;
  interactionCount: number;
  results: CaseDiagnosisResult[];
  artifacts?: { id: string; name: string; digest: string; evaluationId?: string }[];
}

export interface CaseDiagnosisResult {
  id: string;
  evaluator: string;
  version?: string;
  score: number | null;
  summary?: string;
  evidence?: Readonly<Record<string, unknown>>;
  humanScore?: number | null;
  humanReason?: string | null;
}

export interface CaseRun {
  id: string;
  state: DiagnosisRun['state'];
  createdAt: string;
}

export interface CaseDiagnosisStartInput {
  readonly resultIds: string[];
  readonly expectedInputHash: string;
  readonly key: string;
  readonly background?: boolean;
}

export interface CaseDiagnosisService {
  list(context: WorkspaceContext, experimentId: string, caseId: string): Promise<{
    runs: CaseRun[];
    candidates: CaseDiagnosisResult[];
  }>;
  preview(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[]): Promise<{
    inputHash: string; snapshot: CaseDiagnosisTarget; capability: import('./diagnosis-plugin-service').DiagnosisCapability;
  }>;
  start(context: WorkspaceContext, experimentId: string, caseId: string,
    input: CaseDiagnosisStartInput): Promise<{ id: string; state: DiagnosisRun['state'] }>;
}

export interface CaseDiagnosisSnapshot extends CaseDiagnosisTarget {
  experimentId: string;
  caseId: string;
  inputHash: string;
}

export type CaseDiagnosisReader = (context: WorkspaceContext, experimentId: string, caseId: string) => Promise<CaseDiagnosisTarget>;

export interface CaseDiagnosisRecords {
  listCaseRuns(context: WorkspaceContext, subject: { experimentId: string; caseId: string }): Promise<CaseRun[]>;
  startCaseRun(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot): Promise<{ id: string; state?: DiagnosisRun['state'] }>;
  queueCaseRun?(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot): Promise<{ id: string; state?: DiagnosisRun['state'] }>;
  findQueuedCaseRun?(context: WorkspaceContext, experimentId: string, caseId: string, key: string, inputHash: string,
    resultIds: readonly string[]): Promise<{ id: string; state?: DiagnosisRun['state'] } | undefined>;
}
