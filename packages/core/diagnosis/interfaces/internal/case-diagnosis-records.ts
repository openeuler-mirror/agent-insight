import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { CaseDiagnosisSnapshot, CaseDiagnosisStartInput, CaseDiagnosisTarget, CaseRun } from '../case-diagnosis-service';
import type { DiagnosisInput, DiagnosisRun } from '../diagnosis-service';

export type CaseDiagnosisReader = (context: WorkspaceContext, experimentId: string, caseId: string) => Promise<CaseDiagnosisTarget>;

export interface CaseDiagnosisRecords {
  listCaseRuns(context: WorkspaceContext, subject: { experimentId: string; caseId: string }): Promise<CaseRun[]>;
  startCaseRun(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot): Promise<{ id: string; state?: DiagnosisRun['state'] }>;
  queueCaseRun?(context: WorkspaceContext, diagnosis: DiagnosisInput, key: string, snapshot: CaseDiagnosisSnapshot): Promise<{ id: string; state?: DiagnosisRun['state'] }>;
  findQueuedCaseRun?(context: WorkspaceContext, experimentId: string, caseId: string, key: string, inputHash: string,
    resultIds: readonly string[], review?: CaseDiagnosisStartInput['review']): Promise<{ id: string; state?: DiagnosisRun['state'] } | undefined>;
}
