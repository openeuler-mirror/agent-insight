import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DiagnosisRun } from './diagnosis-service';

export interface CaseDiagnosisTarget {
  experimentName?: string;
  /** Verified against the device files or the exact description sent to the routing model. */
  skill?: { name: string; version: number; digest: string };
  trigger?: { description: string };
  input: string;
  actualOutput: string;
  referenceOutput: string | null;
  traceId?: string;
  traceRevision?: string;
  executionSpanId?: string;
  interactionCount: number;
  results: CaseDiagnosisResult[];
  artifacts?: { id: string; name: string; digest: string; evaluationId?: string; mediaType?: string; sizeBytes?: number }[];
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
  inputHash?: string;
  state: DiagnosisRun['state'];
  createdAt: string;
}

export interface CaseDiagnosisStartInput {
  readonly review?: 'team-evidence';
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
