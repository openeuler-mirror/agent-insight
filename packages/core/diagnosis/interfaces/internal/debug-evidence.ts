import type { ExecutionArchiveReliability } from '../../../observation/interfaces/execution-archive-service';
import type { RecordedDiagnosisSkill } from './trace-diagnostics';

export type WorkflowSkillRef = { name: string; version?: number };
export type WorkflowDelegatedAgent = { spanId: string; agentName?: string; spanIds: string[]; skills: WorkflowSkillRef[] };
export type WorkflowDelegation = { anchorSpanId: string; spanIds: string[]; agents: WorkflowDelegatedAgent[] };

export interface EvidenceStep {
  step: number;
  spanId: string;
  outsideExecution?: true;
  outsideSkill?: true;
  title: string;
  module: string;
  inputContext: string;
  agentOutput: string;
  environmentResponse: string;
  errorType?: string;
  errorEvidence?: string;
}

export interface ArchivedDebugEvidence {
  executionId: string;
  traceId: string;
  revision: string;
  totalSteps: number;
  steps: EvidenceStep[];
  skillSample?: { spanId: string; title: string; status?: string; input: string; output: string }[];
  faults: ExecutionArchiveReliability['faults'];
  skill?: RecordedDiagnosisSkill;
  delegations?: WorkflowDelegation[];
}
