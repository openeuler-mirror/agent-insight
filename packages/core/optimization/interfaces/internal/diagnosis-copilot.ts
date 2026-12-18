import type { CallContext, WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { DiagnosisOptimizationEvent, PlanItem, SkillDraft, SkillDraftVerification, SkillFiles, SkillReference } from '../skill-optimization-service';
import type { OptimizationDiagnosis } from './skill-candidates';
import type { StoredOptimizationSession } from './skill-optimization-sessions';

type WithoutSequence<T> = T extends { sequence: number } ? Omit<T, 'sequence'> : never;
export type DiagnosisRunEvent = WithoutSequence<DiagnosisOptimizationEvent>;
export type DiagnosisToolEvent = Extract<DiagnosisRunEvent, { kind: 'tool' }>;
export type DiagnosisRunInput = { sessionId: string; planId: string; items: PlanItem[]; constraints?: string };
export type DiagnosisRunDraft = SkillDraft & { verification: SkillDraftVerification };

export interface DiagnosisCopilotOptions<Workbench> {
  projectId: string;
  workbenchIdPrefix: string;
  diagnose(context: WorkspaceContext, id: string): Promise<OptimizationDiagnosis>;
  resolveVersion(context: CallContext, asset: SkillReference): Promise<{ name: string; version: number; files: SkillFiles }>;
  insert(context: WorkspaceContext, session: StoredOptimizationSession, files: SkillFiles): Promise<Workbench>;
}

export interface DiagnosisPlanExecution {
  context: WorkspaceContext;
  row: StoredOptimizationSession;
  input: DiagnosisRunInput;
  original: SkillFiles;
  instructions: string;
  inspect(files: SkillFiles): { highIssueCount: number; redacted: ReadonlyMap<string, string> };
  run(context: CallContext, input: { files: SkillFiles; prompt: string; writable: readonly string[];
    onTool: (event: DiagnosisToolEvent) => Promise<void> }): Promise<{ files: SkillFiles; text: string }>;
  append(event: DiagnosisRunEvent): Promise<void>;
}
