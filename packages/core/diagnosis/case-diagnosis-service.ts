import type { WorkspaceContext } from '../foundation/common/context/call-context';
import type { DiagnosisInput, DiagnosisRun } from './diagnosis-service';

export interface CaseDiagnosisTarget {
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
}

interface CaseRun {
  id: string;
  state: DiagnosisRun['state'];
  createdAt: string;
}

export interface CaseDiagnosisService {
  list(context: WorkspaceContext, experimentId: string, caseId: string): Promise<{
    runs: CaseRun[];
    candidates: CaseDiagnosisResult[];
  }>;
  preview(context: WorkspaceContext, experimentId: string, caseId: string, resultIds: string[]): Promise<{
    inputHash: string; snapshot: CaseDiagnosisTarget;
  }>;
  start(context: WorkspaceContext, experimentId: string, caseId: string, input: {
    resultIds: string[]; expectedInputHash: string; key: string;
  }): Promise<{ id: string; state: DiagnosisRun['state'] }>;
}

export interface CaseDiagnosisSubject {
  experimentId: string;
  caseId: string;
  inputHash: string;
  results: readonly CaseDiagnosisResult[];
  benchmarkSnapshot?: CaseDiagnosisTarget;
}

export type CaseDiagnosisReader = (context: WorkspaceContext, experimentId: string, caseId: string) => Promise<CaseDiagnosisTarget>;

export interface CaseDiagnosisRecords {
  listCaseRuns(context: WorkspaceContext, subject: { experimentId: string; caseId: string }): Promise<CaseRun[]>;
  startCaseRun(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, subject: CaseDiagnosisSubject): Promise<{ id: string }>;
}
